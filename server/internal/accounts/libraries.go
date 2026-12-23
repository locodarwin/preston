package accounts

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"

	"github.com/locodarwin/preston/server/internal/authz"
	mailer "github.com/locodarwin/preston/server/internal/mail"
	"github.com/locodarwin/preston/server/internal/pagetemplates"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
)

// LibrarySummary is a library as one member sees it.
type LibrarySummary = sqlitedb.ListLibrariesForUserRow

// Member is a library member with their role.
type Member = sqlitedb.ListMembersRow

// Libraries lists the libraries a user belongs to, personal first. One where
// they are a guest goes by who shares with them.
func (s *Service) Libraries(ctx context.Context, userID string) ([]LibrarySummary, error) {
	list, err := s.st.ListLibrariesForUser(ctx, userID)
	if err != nil {
		return nil, err
	}
	for i, ws := range list {
		if authz.Role(ws.Role) != authz.Guest {
			continue
		}
		// What a library is called, and its address, are for its members.
		if list[i].Name, err = s.sharedBy(ctx, ws.ID, userID); err != nil {
			return nil, err
		}
		list[i].Slug = ws.ID
	}
	return list, nil
}

// access loads the library and the user's role in it, and checks the
// role allows action. Non-members get NotFound, so library IDs reveal
// nothing to outsiders.
func (s *Service) access(ctx context.Context, q store.Queries, userID, libraryID string, action authz.Action) (store.Library, authz.Role, error) {
	ws, err := q.GetLibrary(ctx, libraryID)
	if errors.Is(err, sql.ErrNoRows) {
		return ws, "", fail(NotFound, "No such library.")
	}
	if err != nil {
		return ws, "", err
	}
	m, err := q.GetMembership(ctx, sqlitedb.GetMembershipParams{LibraryID: libraryID, UserID: userID})
	if errors.Is(err, sql.ErrNoRows) {
		return ws, "", fail(NotFound, "No such library.")
	}
	if err != nil {
		return ws, "", err
	}
	role := authz.Role(m.Role)
	if !authz.Can(role, action) {
		return ws, role, fail(Forbidden, "Your role in this library does not allow that.")
	}
	return ws, role, nil
}

// errPersonal refuses anyone else a place in a personal library: people,
// guests, roles in its projects and private projects.
var errPersonal = &Error{Kind: Forbidden, Code: "personal_library",
	Message: "Your own notebook is only yours, so nobody else can be in it. Make another notebook to work with others."}

// ErrPersonal is errPersonal, for what sync refuses.
func ErrPersonal() error { return errPersonal }

// notPersonal refuses what brings someone else into a personal library.
func notPersonal(ctx context.Context, q store.Queries, libraryID string) error {
	ws, err := q.GetLibrary(ctx, libraryID)
	if err == nil && ws.IsPersonal {
		err = errPersonal
	}
	return err
}

// CreateLibrary makes a shared library owned by the user.
func (s *Service) CreateLibrary(ctx context.Context, userID, name string) (LibrarySummary, error) {
	name, err := cleanName(name, "Library name")
	if err != nil {
		return LibrarySummary{}, err
	}
	id := newID()
	slug := slugFor(name)
	err = s.st.InTx(ctx, func(q store.Queries) error {
		now := store.Now()
		if err := q.CreateLibrary(ctx, sqlitedb.CreateLibraryParams{ID: id, Name: name, Slug: slug, IsPersonal: false, Now: now}); err != nil {
			return err
		}
		if err := pagetemplates.Add(ctx, q, id, now); err != nil {
			return err
		}
		return q.CreateMembership(ctx, sqlitedb.CreateMembershipParams{LibraryID: id, UserID: userID, Role: string(authz.Owner), Now: now})
	})
	if err == nil {
		s.events.MembershipChanged(userID)
	}
	return LibrarySummary{ID: id, Name: name, Slug: slug, IsPersonal: false, Role: string(authz.Owner)}, err
}

// RenameLibrary changes a library's name.
func (s *Service) RenameLibrary(ctx context.Context, userID, libraryID, name string) error {
	name, err := cleanName(name, "Library name")
	if err != nil {
		return err
	}
	if _, _, err := s.access(ctx, s.st, userID, libraryID, authz.RenameLibrary); err != nil {
		return err
	}
	return s.st.RenameLibrary(ctx, sqlitedb.RenameLibraryParams{ID: libraryID, Name: name, Now: store.Now()})
}

// DeleteLibrary removes a shared library. A personal library stays
// as long as its user does.
func (s *Service) DeleteLibrary(ctx context.Context, userID, libraryID string) error {
	ws, _, err := s.access(ctx, s.st, userID, libraryID, authz.DeleteLibrary)
	if err != nil {
		return err
	}
	if ws.IsPersonal {
		return fail(Invalid, "Your own notebook can't be deleted.")
	}
	members, err := s.st.ListMemberIDs(ctx, libraryID)
	if err != nil {
		return err
	}
	// A private project is its owner's, and does not go with the library. If
	// the rest fails, those are in their owners' own libraries already, and
	// trying again deletes what is left. What is in someone's Unfiled goes to
	// their own library too, as this one is deleted.
	if s.content != nil {
		if err := s.content.ReturnPrivateProjects(ctx, libraryID, userID); err != nil {
			return err
		}
	}
	end := func(q store.Queries) error {
		return q.DeleteLibrary(ctx, sqlitedb.DeleteLibraryParams{ID: libraryID, Now: store.NullNow()})
	}
	if s.content != nil {
		err = s.content.EndLibrary(ctx, libraryID, end)
	} else {
		err = s.st.InTx(ctx, end)
	}
	if err != nil {
		return err
	}
	for _, id := range members {
		s.events.AccessChanged(libraryID, id)
	}
	s.events.MembershipChanged(members...)
	return nil
}

// Members lists a library's members.
func (s *Service) Members(ctx context.Context, userID, libraryID string) ([]Member, error) {
	if _, _, err := s.access(ctx, s.st, userID, libraryID, authz.ViewMembers); err != nil {
		return nil, err
	}
	return s.st.ListMembers(ctx, libraryID)
}

// ChangeRole moves a member to a new role. A library always keeps at
// least one owner. A move to or from guest changes which projects the
// member sees, so their devices load the library afresh; a guest who
// moves up loses the projects given to them one by one.
func (s *Service) ChangeRole(ctx context.Context, userID, libraryID, memberID string, to authz.Role) error {
	defer s.membershipChanged(memberID)
	reset := false
	err := s.st.InTx(ctx, func(q store.Queries) error {
		// The library before its members, as a change that resets guests
		// takes them (LockLibrary, in queries.sql). Then the owners, so the roles read
		// below are as they stand once any other owner's change has finished
		// (see keepAnOwner).
		if err := q.LockLibrary(ctx, libraryID); err != nil {
			return err
		}
		if err := q.LockOwners(ctx, libraryID); err != nil {
			return err
		}
		ws, actor, err := s.access(ctx, q, userID, libraryID, authz.ManageMembers)
		if err != nil {
			return err
		}
		if ws.IsPersonal {
			return errPersonal
		}
		target, err := q.GetMembership(ctx, sqlitedb.GetMembershipParams{LibraryID: libraryID, UserID: memberID})
		if errors.Is(err, sql.ErrNoRows) {
			return fail(NotFound, "That person is not a member of this library.")
		}
		if err != nil {
			return err
		}
		from := authz.Role(target.Role)
		if !to.Valid() {
			return fail(Invalid, "%q is not a role.", to)
		}
		if !authz.CanChangeRole(actor, from, to) {
			return fail(Forbidden, "Your role does not allow that change.")
		}
		if err := keepAnOwner(ctx, q, libraryID, from, to); err != nil {
			return err
		}
		if err := q.UpdateMemberRole(ctx, sqlitedb.UpdateMemberRoleParams{LibraryID: libraryID, UserID: memberID, Role: string(to)}); err != nil {
			return err
		}
		if reset = from != to && (from == authz.Guest || to == authz.Guest); !reset {
			return nil
		}
		// Projects are given to guests only. A guest who becomes a member
		// sees them all anyway, and should they become a guest again, they
		// start with none rather than with whatever they had before.
		if from == authz.Guest {
			if err := q.DeleteOpenProjectAccess(ctx, sqlitedb.DeleteOpenProjectAccessParams{UserID: memberID, LibraryID: libraryID}); err != nil {
				return err
			}
		}
		return store.ResetMember(ctx, q, libraryID, memberID)
	})
	if err == nil && reset {
		s.events.AccessChanged(libraryID, memberID)
		s.settle(ctx, libraryID, memberID)
	}
	return err
}

// settle finds a home for the projects of someone who left a library, or
// is a guest there now (syncer.SettleProjects), and takes what is in the Unfiled
// of someone who left to their own library (SettleUnfiled). They have left whatever becomes
// of it: a failure is logged, and the daily purge tries again.
func (s *Service) settle(ctx context.Context, libraryID, userID string) {
	if s.content == nil {
		return
	}
	ctx = context.WithoutCancel(ctx)
	if err := s.content.SettleProjects(ctx, libraryID); err != nil {
		s.log.Warn("finding a home for projects whose owner left", "library", libraryID, "err", err)
	}
	if err := s.content.SettleUnfiled(ctx, libraryID, userID); err != nil {
		s.log.Warn("taking someone's unfiled pages along", "library", libraryID, "err", err)
	}
}

// RemoveMember takes someone out of a library. Members may always remove
// themselves (leave), except the last owner.
func (s *Service) RemoveMember(ctx context.Context, userID, libraryID, memberID string) error {
	defer s.membershipChanged(memberID)
	err := s.st.InTx(ctx, func(q store.Queries) error {
		// First, as in ChangeRole; this resets nobody, so it leaves the
		// library be.
		if err := q.LockOwners(ctx, libraryID); err != nil {
			return err
		}
		action := authz.ManageMembers
		if memberID == userID {
			action = authz.ViewLibrary
		}
		ws, actor, err := s.access(ctx, q, userID, libraryID, action)
		if err != nil {
			return err
		}
		target, err := q.GetMembership(ctx, sqlitedb.GetMembershipParams{LibraryID: libraryID, UserID: memberID})
		if errors.Is(err, sql.ErrNoRows) {
			return fail(NotFound, "That person is not a member of this library.")
		}
		if err != nil {
			return err
		}
		from := authz.Role(target.Role)
		if ws.IsPersonal {
			return fail(Invalid, "You can't leave your own notebook.")
		}
		if memberID != userID && !authz.CanRemove(actor, from) {
			return fail(Forbidden, "Your role does not allow removing that member.")
		}
		if err := keepAnOwner(ctx, q, libraryID, from, ""); err != nil {
			return err
		}
		return s.removeMembership(ctx, q, libraryID, memberID)
	})
	if err == nil {
		// Their open sockets leave the library's documents now.
		s.events.AccessChanged(libraryID, memberID)
		s.settle(ctx, libraryID, memberID)
	}
	return err
}

// removeMembership takes someone out of a library and everything they had
// there as a member, inside the caller's transaction, once the caller has
// checked they may go.
func (s *Service) removeMembership(ctx context.Context, q store.Queries, libraryID, memberID string) error {
	if err := q.DeleteMembership(ctx, sqlitedb.DeleteMembershipParams{LibraryID: libraryID, UserID: memberID}); err != nil {
		return err
	}
	if err := q.DeleteMemberProjectAccess(ctx, sqlitedb.DeleteMemberProjectAccessParams{UserID: memberID, LibraryID: libraryID}); err != nil {
		return err
	}
	if err := q.DeleteMemberNotifications(ctx, sqlitedb.DeleteMemberNotificationsParams{UserID: memberID, LibraryID: libraryID}); err != nil {
		return err
	}
	if err := q.DeleteMemberApiTokenLibraries(ctx, sqlitedb.DeleteMemberApiTokenLibrariesParams{UserID: memberID, LibraryID: libraryID}); err != nil {
		return err
	}
	return q.RevokeEmptyApiTokens(ctx, sqlitedb.RevokeEmptyApiTokensParams{UserID: memberID, Now: store.NullNow()})
}

// membershipChanged notifies a user; a no-op change costs one harmless
// library reload on their devices.
func (s *Service) membershipChanged(userID string) { s.events.MembershipChanged(userID) }

// keepAnOwner refuses a change that would leave a library with no owner.
// Its caller takes LockOwners first, before reading anyone's role: on
// Postgres two owners demoting or removing each other at once would each
// count two owners and leave none. Held, the second waits for the first
// to finish, then reads the roles and counts again.
func keepAnOwner(ctx context.Context, q store.Queries, libraryID string, from, to authz.Role) error {
	if from != authz.Owner || to == authz.Owner {
		return nil
	}
	n, err := q.CountOwners(ctx, libraryID)
	if err != nil {
		return err
	}
	if n <= 1 {
		return fail(Conflict, "A library needs at least one owner. Make someone else an owner first.")
	}
	return nil
}

// Invite emails someone a link to join a shared library.
func (s *Service) Invite(ctx context.Context, inviter store.User, libraryID, rawEmail string, role authz.Role) (store.Invite, error) {
	email, err := normalizeEmail(rawEmail)
	if err != nil {
		return store.Invite{}, err
	}
	ws, actor, err := s.access(ctx, s.st, inviter.ID, libraryID, authz.InviteMembers)
	if err != nil {
		return store.Invite{}, err
	}
	if ws.IsPersonal {
		return store.Invite{}, errPersonal
	}
	if !role.Valid() {
		return store.Invite{}, fail(Invalid, "%q is not a role.", role)
	}
	if !authz.CanInviteAs(actor, role) {
		return store.Invite{}, fail(Forbidden, "Only an owner can invite another owner.")
	}
	if existing, err := s.st.GetUserByEmail(ctx, email); err == nil {
		_, err := s.st.GetMembership(ctx, sqlitedb.GetMembershipParams{LibraryID: libraryID, UserID: existing.ID})
		if err == nil {
			return store.Invite{}, fail(Conflict, "%s is already a member.", email)
		}
	}

	return s.sendInvite(ctx, inviter, invitation{
		libraryID: libraryID, email: email, role: role,
		subject: inviter.Name + " invited you to " + ws.Name + " on Preston",
		text:    inviter.Name + " invited you to join the library " + ws.Name + " on Preston.",
	})
}

// invitation is one to send: into a library, or as a guest into one project of
// it.
type invitation struct {
	libraryID, email string
	role             authz.Role
	projectID        string
	projectRole      authz.ProjectRole
	subject, text    string
}

// sendInvite makes an invitation and emails its link.
func (s *Service) sendInvite(ctx context.Context, inviter store.User, i invitation) (store.Invite, error) {
	libraryID := i.libraryID
	now := store.Now()
	// Invitations go out by email under the instance's name, with words
	// the inviter chose (their name, the library's): a cap on how many
	// can wait keeps a library from sending mail in bulk.
	pending, err := s.st.ListPendingInvites(ctx, sqlitedb.ListPendingInvitesParams{LibraryID: libraryID, Now: now})
	if err != nil {
		return store.Invite{}, err
	}
	if len(pending) >= maxPendingInvites {
		return store.Invite{}, &Error{Kind: Conflict, Code: "too_many_invites",
			Message: fmt.Sprintf("This library has %d invitations waiting, the most it can have. Cancel some, or wait for them to be accepted.", maxPendingInvites)}
	}
	token, hash := newToken()
	id := newID()
	if err := s.st.CreateInvite(ctx, sqlitedb.CreateInviteParams{
		ID: id, LibraryID: libraryID, Email: i.email, Role: string(i.role), TokenHash: hash,
		InvitedBy: inviter.ID, Now: now, ExpiresAt: now.Add(inviteLifetime),
		ProjectID:   sql.NullString{String: i.projectID, Valid: i.projectID != ""},
		ProjectRole: sql.NullString{String: string(i.projectRole), Valid: i.projectRole != ""},
	}); err != nil {
		return store.Invite{}, err
	}
	link := s.cfg.BaseURL + "/invite?token=" + token
	err = s.mail.Send(ctx, mailer.Message{
		To: i.email, Subject: i.subject,
		Text: i.text + "\n\nOpen this link to accept:\n\n" + link + "\n\nThe invitation expires in 7 days.\n",
	})
	if err != nil {
		return store.Invite{}, err
	}
	invites, err := s.st.ListPendingInvites(ctx, sqlitedb.ListPendingInvitesParams{LibraryID: libraryID, Now: now})
	for _, inv := range invites {
		if inv.ID == id {
			return inv, err
		}
	}
	return store.Invite{}, err
}

// PendingInvites lists a library's open invitations, but not those to a
// project whose people the one asking does not manage: they may not know of it.
func (s *Service) PendingInvites(ctx context.Context, userID, libraryID string) ([]store.Invite, error) {
	_, role, err := s.access(ctx, s.st, userID, libraryID, authz.InviteMembers)
	if err != nil {
		return nil, err
	}
	list, err := s.st.ListPendingInvites(ctx, sqlitedb.ListPendingInvitesParams{LibraryID: libraryID, Now: store.Now()})
	if err != nil {
		return nil, err
	}
	out := make([]store.Invite, 0, len(list))
	for _, inv := range list {
		ok, err := s.managesInvite(ctx, s.st, userID, libraryID, role, inv)
		if err != nil {
			return nil, err
		}
		if ok {
			out = append(out, inv)
		}
	}
	return out, nil
}

// RevokeInvite cancels an open invitation, to the library or to a project
// whose people the one asking manages.
func (s *Service) RevokeInvite(ctx context.Context, userID, libraryID, inviteID string) error {
	_, role, err := s.access(ctx, s.st, userID, libraryID, authz.ViewLibrary)
	if err != nil {
		return err
	}
	list, err := s.st.ListPendingInvites(ctx, sqlitedb.ListPendingInvitesParams{LibraryID: libraryID, Now: store.Now()})
	if err != nil {
		return err
	}
	i := slices.IndexFunc(list, func(inv store.Invite) bool { return inv.ID == inviteID })
	if i < 0 && !authz.Can(role, authz.InviteMembers) {
		return fail(Forbidden, "Your role in this library does not allow that.")
	}
	if i >= 0 {
		ok, err := s.managesInvite(ctx, s.st, userID, libraryID, role, list[i])
		if err != nil {
			return err
		}
		if !ok && !authz.Can(role, authz.InviteMembers) {
			return fail(Forbidden, "Your role in this library does not allow that.")
		}
		if !ok {
			return fail(NotFound, "No such invitation.")
		}
	}
	n, err := s.st.RevokeInvite(ctx, sqlitedb.RevokeInviteParams{ID: inviteID, LibraryID: libraryID, Now: store.NullNow()})
	if err == nil && n == 0 {
		return fail(NotFound, "No such invitation.")
	}
	return err
}

// InvitePreview is what the invite page shows before accepting.
type InvitePreview = sqlitedb.GetPendingInviteRow

// PreviewInvite describes an invitation from its link token.
func (s *Service) PreviewInvite(ctx context.Context, token string) (InvitePreview, error) {
	inv, err := s.st.GetPendingInvite(ctx, sqlitedb.GetPendingInviteParams{TokenHash: hashToken(token), Now: store.Now()})
	if errors.Is(err, sql.ErrNoRows) {
		return inv, fail(NotFound, "This invitation has expired, was canceled or was already used.")
	}
	return inv, err
}

// AcceptInvite joins the invited library. Holding the link proves the
// invited address, so someone new gets an account for it on the spot. A
// signed-in user joins as themselves, whatever address the invite named,
// as a member or guest: a link to run the library (admin, owner) is for
// the address it was sent to, since anyone it was passed on to would
// otherwise take the role.
// The result carries a session token only when a new account was made.
// Joining goes in the person's security log.
func (s *Service) AcceptInvite(ctx context.Context, token string, current *store.User, name string, c Client) (*SignedIn, string, error) {
	var user store.User
	var libraryID, inviterID, projectID string
	created := false
	err := s.st.InTx(ctx, func(q store.Queries) error {
		created = false
		inv, err := q.GetPendingInvite(ctx, sqlitedb.GetPendingInviteParams{TokenHash: hashToken(token), Now: store.Now()})
		if errors.Is(err, sql.ErrNoRows) {
			return fail(NotFound, "This invitation has expired, was canceled or was already used.")
		}
		if err != nil {
			return err
		}
		libraryID, inviterID, projectID = inv.LibraryID, inv.InvitedBy, inv.ProjectID.String
		// What it is to, which is all someone invited to a project is told.
		to := inv.LibraryName
		if inv.ProjectID.Valid {
			to = inv.ProjectName.String
		}
		// Whoever sent it must still be able to: an invitation is not a way
		// back in for someone removed, or to a role they no longer hold.
		gone := fail(NotFound, "This invitation no longer works: whoever sent it can no longer invite you to %s. Ask for a new one.", to)
		if ok, err := maySend(ctx, q, inv); err != nil {
			return err
		} else if !ok {
			return gone
		}
		switch {
		case current != nil:
			if role := authz.Role(inv.Role); role != authz.Member && role != authz.Guest && lowerASCII(current.Email) != lowerASCII(inv.Email) {
				return fail(Forbidden, "This invitation is for %s, to help run %s. Sign in as %s to accept it, or ask for one to your own address.", inv.Email, inv.LibraryName, inv.Email)
			}
			user = *current
		default:
			user, err = q.GetUserByEmail(ctx, inv.Email)
			if errors.Is(err, sql.ErrNoRows) {
				clean, nameErr := cleanName(name, "Name")
				if nameErr != nil {
					return nameErr
				}
				user, err = createUser(ctx, q, clean, inv.Email, false)
				created = true
			}
			if err != nil {
				return err
			}
		}
		m, err := q.GetMembership(ctx, sqlitedb.GetMembershipParams{LibraryID: inv.LibraryID, UserID: user.ID})
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		here := err == nil
		if here && !inv.ProjectID.Valid {
			return fail(Conflict, "You are already a member of %s.", inv.LibraryName)
		}
		if n, err := q.AcceptInvite(ctx, sqlitedb.AcceptInviteParams{ID: inv.ID, Now: store.NullNow()}); err != nil {
			return err
		} else if n == 0 {
			return fail(Conflict, "This invitation was just used.")
		}
		if !here {
			m.Role = inv.Role
			if err := q.CreateMembership(ctx, sqlitedb.CreateMembershipParams{
				LibraryID: inv.LibraryID, UserID: user.ID, Role: inv.Role, Now: store.Now(),
			}); err != nil {
				return err
			}
		}
		if inv.ProjectID.Valid {
			if err := joinProject(ctx, q, inv, user.ID, authz.Role(m.Role)); err != nil {
				return err
			}
		}
		// Someone who was a member before may have a device that never
		// heard they left, still holding what they saw then. Their pulls
		// from before now answer 410, so it loads afresh.
		if err := store.ResetMember(ctx, q, inv.LibraryID, user.ID); err != nil {
			return err
		}
		_, err = record(ctx, q, user.ID, EventInviteAccepted, "", to, c, false, store.Now())
		return err
	})
	if err != nil {
		return nil, "", err
	}
	s.events.MembershipChanged(user.ID)
	s.events.AccessChanged(libraryID, user.ID)
	s.notices.InviteAccepted(ctx, libraryID, projectID, inviterID, user.ID)
	s.peopleChanged(ctx, user.ID)
	// An existing user who is not signed in proves themselves the usual
	// way; only a brand-new account is signed in by the invite itself, and
	// not one at the organization's domains, which signs in with it alone.
	if current == nil && created {
		button, must, err := s.orgMustUse(ctx, user.Email)
		if err != nil {
			return nil, libraryID, err
		}
		if must {
			return &SignedIn{User: user, OrgButton: button, ProjectID: projectID}, libraryID, nil
		}
		in, err := s.startSession(ctx, user, c, MethodInvite)
		if err == nil {
			in.ProjectID = projectID
		}
		return in, libraryID, err
	}
	return &SignedIn{User: user, ProjectID: projectID}, libraryID, nil
}
