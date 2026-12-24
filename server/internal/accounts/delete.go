package accounts

import (
	"context"
	"database/sql"
	"slices"
	"strings"

	"github.com/locodarwin/preston/server/internal/access"
	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
)

// Content is what deleting an account needs from sync: taking the person
// out of the content of a notebook they leave behind, on every device.
type Content interface {
	Forget(ctx context.Context, notebookID, userID string) error
	// SettleSubnotebooks finds a home for subnotebooks whose owner is not in the
	// notebook any more, and ReturnPrivateSubnotebooks sends the private ones of a
	// notebook about to be deleted to their owners' own.
	SettleSubnotebooks(ctx context.Context, notebookID string) error
	ReturnPrivateSubnotebooks(ctx context.Context, notebookID, deletedBy string) error
	// SettleUnfiled takes what is in someone's Unfiled in a notebook they left
	// to their own notebook, or deletes it when their account is gone.
	SettleUnfiled(ctx context.Context, notebookID, userID string) error
	// EndNotebook runs end, which deletes a notebook, and in the same
	// transaction takes what is in everyone's Unfiled there to their own.
	EndNotebook(ctx context.Context, notebookID string, end func(store.Queries) error) error
}

// SetContent connects sync for account deletion.
func (s *Service) SetContent(c Content) { s.content = c }

// DeletedName is what a deleted account is called wherever its work stays.
const DeletedName = "Deleted user"

// DeleteAccount removes a person from Preston, once they have typed their
// email address to confirm. Their personal notebook goes, and so does
// every shared one where they are the only member. Shared notebooks with
// others in them keep what the person wrote, credited to "Deleted user", but
// for a private subnotebook of theirs that has no editor to take it over, which
// goes (DeletedSubnotebooks), and what is in their Unfiled. It is refused
// while they are the last owner of a notebook others use (ownership must
// move first) or the instance's last admin; a notebook already deleted
// never stops it. Every session ends.
func (s *Service) DeleteAccount(ctx context.Context, userID, typedEmail string) error {
	user, err := s.st.GetUser(ctx, userID)
	if err != nil {
		return err
	}
	if user.DeletedAt.Valid {
		return fail(NotFound, "This account is already deleted.")
	}
	if !strings.EqualFold(strings.TrimSpace(typedEmail), user.Email) {
		return fail(Invalid, "Type your email address, %s, to confirm.", user.Email)
	}
	if user.IsInstanceAdmin {
		n, err := s.st.CountInstanceAdmins(ctx)
		if err != nil {
			return err
		}
		if n <= 1 {
			return fail(Conflict, "You are this instance's only admin. Make someone else an admin before deleting your account.")
		}
	}
	memberships, err := s.st.ListUserMemberships(ctx, userID)
	if err != nil {
		return err
	}
	var blockers []string
	var purge, leave, guested []string // guested are those with nobody else but guests
	owned := map[string]bool{}         // notebooks left behind that they own
	coMembers := map[string]bool{}
	for _, m := range memberships {
		owner := authz.Role(m.Role) == authz.Owner
		lastOwner := owner && m.Owners <= 1
		switch {
		case owner && (m.IsPersonal || m.Members <= 1):
			purge = append(purge, m.ID)
			guested = append(guested, m.ID)
		case lastOwner && m.DeletedAt.Valid:
			// Deleted already, by them: nobody can reach it to take it
			// over, so it goes now rather than block them for good.
			purge = append(purge, m.ID)
		case lastOwner:
			blockers = append(blockers, m.Name)
		default:
			leave = append(leave, m.ID)
			owned[m.ID] = owner
		}
	}
	if len(blockers) > 0 {
		return fail(Conflict, "You are the only owner of %s. Make someone else an owner, or remove the other members, first.",
			strings.Join(blockers, ", "))
	}
	for _, ws := range leave {
		ids, err := access.WhoMeets(ctx, s.st, ws, userID)
		if err != nil {
			return err
		}
		for _, id := range ids {
			coMembers[id] = true
		}
	}
	guests := map[string][]string{}
	for _, ws := range guested {
		ids, err := s.st.ListMemberIDs(ctx, ws)
		if err != nil {
			return err
		}
		for _, id := range ids {
			if id != userID {
				coMembers[id] = true
				guests[ws] = append(guests[ws], id)
			}
		}
	}

	sessions, err := s.st.ListActiveSessions(ctx, sqlitedb.ListActiveSessionsParams{UserID: userID, Now: store.Now()})
	if err != nil {
		return err
	}

	// Content first, through sync, so the other members' devices hear of
	// it; a failure leaves the account as it was, and trying again picks
	// up where this stopped.
	if s.content != nil {
		for _, ws := range leave {
			if err := s.content.Forget(ctx, ws, userID); err != nil {
				return err
			}
		}
	}
	err = s.st.InTx(ctx, func(q store.Queries) error {
		// The checks again, under locks, now that nothing can change
		// under them: an admin or co-owner leaving at the same moment
		// must not leave the instance without an admin, or a notebook
		// without an owner.
		if user.IsInstanceAdmin {
			if err := q.LockInstanceAdmins(ctx); err != nil {
				return err
			}
			n, err := q.CountInstanceAdmins(ctx)
			if err != nil {
				return err
			}
			if n <= 1 {
				return fail(Conflict, "You are this instance's only admin. Make someone else an admin before deleting your account.")
			}
		}
		for _, ws := range leave {
			if !owned[ws] {
				continue
			}
			if err := q.LockOwners(ctx, ws); err != nil {
				return err
			}
			n, err := q.CountOwners(ctx, ws)
			if err != nil {
				return err
			}
			if n <= 1 {
				return fail(Conflict, "Another owner of a notebook you share just left. Make someone else an owner there, then try again.")
			}
		}
		if err := forgetInNotifications(ctx, q, user); err != nil {
			return err
		}
		for _, ws := range purge {
			if err := q.PurgeNotebook(ctx, ws); err != nil {
				return err
			}
		}
		if err := deleteUserRows(ctx, q, user); err != nil {
			return err
		}
		if err := q.AnonymizeBots(ctx, sqlitedb.AnonymizeBotsParams{OwnerID: sql.NullString{String: userID, Valid: true}, Now: store.NullNow()}); err != nil {
			return err
		}
		return q.AnonymizeUser(ctx, sqlitedb.AnonymizeUserParams{
			ID: userID, Email: "deleted-" + userID + "@deleted.invalid", Now: store.NullNow(),
		})
	})
	if err != nil {
		return err
	}
	for _, sess := range sessions {
		s.events.SessionEnded(sess.ID)
	}
	for ws, ids := range guests {
		for _, id := range ids {
			s.events.AccessChanged(ws, id)
		}
	}
	for _, ws := range leave {
		s.settle(ctx, ws, userID)
	}
	others := make([]string, 0, len(coMembers)+1)
	for id := range coMembers {
		others = append(others, id)
	}
	s.events.MembershipChanged(append(others, userID)...)
	s.log.Info("account deleted", "user", userID, "notebooks_removed", len(purge), "notebooks_left", len(leave))
	return nil
}

// DeletedSubnotebook is a private subnotebook of someone's in a notebook they share, and
// what deleting their account would do to it.
type DeletedSubnotebook struct {
	SubnotebookID, NotebookID, Name string
	// PassesOn is whether an editor takes it over. If none does, it is
	// deleted with the account.
	PassesOn bool
}

// DeletedSubnotebooks lists someone's private subnotebooks in the notebooks they share, for
// them to see before they delete their account.
func (s *Service) DeletedSubnotebooks(ctx context.Context, userID string) ([]DeletedSubnotebook, error) {
	list, err := s.st.ListPrivateSubnotebooksOf(ctx, sql.NullString{String: userID, Valid: true})
	if err != nil {
		return nil, err
	}
	out := []DeletedSubnotebook{}
	for _, b := range list {
		if !b.DeletedAt.Valid {
			out = append(out, DeletedSubnotebook{SubnotebookID: b.ID, NotebookID: b.NotebookID, Name: b.Name, PassesOn: b.TakenOver})
		}
	}
	return out, nil
}

// DeletedUnfiled is how many notes someone has in their Unfiled in the notebooks
// they share that in holds for, those in the trash too: they go with the account.
func (s *Service) DeletedUnfiled(ctx context.Context, userID string, in func(notebookID string) bool) (int, error) {
	memberships, err := s.st.ListUserMemberships(ctx, userID)
	if err != nil {
		return 0, err
	}
	n := 0
	for _, m := range memberships {
		if m.IsPersonal || m.DeletedAt.Valid || !in(m.ID) {
			continue
		}
		ids, err := s.st.ListUnfiledOf(ctx, sqlitedb.ListUnfiledOfParams{NotebookID: m.ID, UserID: sql.NullString{String: userID, Valid: true}})
		if err != nil {
			return 0, err
		}
		n += len(ids)
	}
	return n, nil
}

// deleteUserRows deletes every per-user row of an account that goes, inside
// the caller's transaction: what it was in, its ways of signing in, its
// tokens and what it was told.
func deleteUserRows(ctx context.Context, q store.Queries, user store.User) error {
	for _, del := range []func(context.Context, string) error{
		q.DeleteUserMemberships, q.DeleteUserSubnotebookAccess, q.DeleteUserNotifications, q.DeleteUserApiTokens,
		q.DeleteUserDesktopCodes, q.DeleteUserPasskeys, q.DeleteUserSessions, q.DeleteUserSecurityEvents,
		q.DeleteUserKnownDevices, q.DeleteUserThemes, q.DeleteUserEmailChanges,
		q.DeleteUserSecondSteps, q.DeleteUserRecoveryCodes, q.DeleteUserSignInSteps, q.DeleteUserSecondStepDue, q.DeleteUserSecondStepReset, q.DeleteUserSecondStepFailures, q.DeleteUserAppCodeState,
		q.DeleteInboundAddress, q.DeleteInboundMailOf,
		q.DeleteUserRuns, q.DeleteUserRules,
	} {
		if err := del(ctx, user.ID); err != nil {
			return err
		}
	}
	// What is in their Unfiled and their own words, and what the change log says
	// of those, which nobody else could see.
	if err := q.DeleteUserUnfiled(ctx, sql.NullString{String: user.ID, Valid: true}); err != nil {
		return err
	}
	if err := q.DeleteUserWords(ctx, sql.NullString{String: user.ID, Valid: true}); err != nil {
		return err
	}
	if err := q.DeleteUserSearches(ctx, user.ID); err != nil {
		return err
	}
	if err := q.DeleteUserFavorites(ctx, user.ID); err != nil {
		return err
	}
	if err := q.DeletePrivateChanges(ctx, sql.NullString{String: store.PrivateScope(user.ID), Valid: true}); err != nil {
		return err
	}
	// An admin's tries of the organization sign-in.
	if err := q.DeleteUserOIDCSignIns(ctx, sql.NullString{String: user.ID, Valid: true}); err != nil {
		return err
	}
	// Its links to the provider, so that the account there can be linked
	// to another here.
	if _, err := q.DeleteUserOIDCLinks(ctx, user.ID); err != nil {
		return err
	}
	if err := q.DeleteUserChallenges(ctx, sql.NullString{String: user.ID, Valid: true}); err != nil {
		return err
	}
	if err := q.DeleteMagicLinks(ctx, user.Email); err != nil {
		return err
	}
	return nil
}

// inviteAccepted is notify.InviteAccepted (notify imports accounts).
const inviteAccepted = "invite_accepted"

// forgetInNotifications takes a person's name and address out of the
// notifications their actions sent others, which name them in their text:
// they read "Deleted user" there as everywhere else.
func forgetInNotifications(ctx context.Context, q store.Queries, user store.User) error {
	list, err := q.ListActorNotifications(ctx, sql.NullString{String: user.ID, Valid: true})
	if err != nil {
		return err
	}
	for _, n := range list {
		title, body := n.Title, n.Body
		if rest, ok := strings.CutPrefix(title, user.Name); ok && user.Name != "" {
			title = DeletedName + rest
		}
		if n.Kind == inviteAccepted {
			body = DeletedName + " accepted your invitation."
		}
		if title == n.Title && body == n.Body {
			continue
		}
		if err := q.UpdateNotificationText(ctx, sqlitedb.UpdateNotificationTextParams{ID: n.ID, Title: title, Body: body}); err != nil {
			return err
		}
	}
	return nil
}

// FormerMember is someone whose work is in a notebook but who no longer
// belongs to it: they left, or deleted their account.
type FormerMember = sqlitedb.ListFormerMembersRow

// FormerMembers lists the people who once worked in a notebook, so their
// comments keep a name.
func (s *Service) FormerMembers(ctx context.Context, userID, notebookID string) ([]FormerMember, error) {
	if _, _, err := s.access(ctx, s.st, userID, notebookID, authz.ViewPeople); err != nil {
		return nil, err
	}
	list, err := s.st.ListFormerMembers(ctx, sqlitedb.ListFormerMembersParams{NotebookID: notebookID, ViewerID: sql.NullString{String: userID, Valid: true}})
	if err != nil {
		return nil, err
	}
	// Only those whose work the asker sees any of.
	seen, err := access.Meet(ctx, s.st, notebookID, userID)
	if err != nil {
		return nil, err
	}
	if err := seen.ReadWork(ctx, s.st, notebookID); err != nil {
		return nil, err
	}
	return slices.DeleteFunc(list, func(m FormerMember) bool { return !seen.Knows(m.ID) }), nil
}
