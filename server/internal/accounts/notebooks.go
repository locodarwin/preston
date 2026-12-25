package accounts

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/authz"
	mailer "github.com/locodarwin/preston/server/internal/mail"
	"github.com/locodarwin/preston/server/internal/notetemplates"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
	"github.com/locodarwin/preston/server/internal/syncer/places"
)

// NotebookSummary is a notebook as one member sees it.
type NotebookSummary = sqlitedb.ListNotebooksForUserRow

// Member is a notebook member with their role.
type Member = sqlitedb.ListMembersRow

// Notebooks lists the notebooks a user belongs to, personal first. One where
// they are a guest goes by who shares with them.
func (s *Service) Notebooks(ctx context.Context, userID string) ([]NotebookSummary, error) {
	return s.notebooks(ctx, userID, func(string) ([]places.Place, bool) { return nil, true })
}

// NotebooksWithin are the notebooks that a request reaches, as far as its token goes: one
// where its person is a guest goes by who shares what the token reaches.
func (s *Service) NotebooksWithin(ctx context.Context, a *Authenticated) ([]NotebookSummary, error) {
	list, err := s.notebooks(ctx, a.User.ID, a.Within)
	return slices.DeleteFunc(list, func(ws NotebookSummary) bool { return !a.Reaches(ws.ID) }), err
}

func (s *Service) notebooks(ctx context.Context, userID string, within func(notebookID string) ([]places.Place, bool)) ([]NotebookSummary, error) {
	list, err := s.st.ListNotebooksForUser(ctx, userID)
	if err != nil {
		return nil, err
	}
	for i, ws := range list {
		if authz.Role(ws.Role) != authz.Guest {
			continue
		}
		// What a notebook is called, and its address, are for its members.
		if list[i].Name, err = s.sharedBy(ctx, ws.ID, userID, within); err != nil {
			return nil, err
		}
		list[i].Slug = ws.ID
	}
	return list, nil
}

// access loads the notebook and the user's role in it, and checks the
// role allows action. Non-members get NotFound, so notebook IDs reveal
// nothing to outsiders.
func (s *Service) access(ctx context.Context, q store.Queries, userID, notebookID string, action authz.Action) (store.Notebook, authz.Role, error) {
	ws, err := q.GetNotebook(ctx, notebookID)
	if errors.Is(err, sql.ErrNoRows) {
		return ws, "", fail(NotFound, "No such notebook.")
	}
	if err != nil {
		return ws, "", err
	}
	m, err := q.GetMembership(ctx, sqlitedb.GetMembershipParams{NotebookID: notebookID, UserID: userID})
	if errors.Is(err, sql.ErrNoRows) {
		return ws, "", fail(NotFound, "No such notebook.")
	}
	if err != nil {
		return ws, "", err
	}
	role := authz.Role(m.Role)
	if !authz.Can(role, action) {
		return ws, role, fail(Forbidden, "Your role in this notebook does not allow that.")
	}
	return ws, role, nil
}

// errPersonal refuses anyone else a place in a personal notebook: people,
// guests, roles in its subnotebooks and private subnotebooks.
var errPersonal = &Error{Kind: Forbidden, Code: "personal_notebook",
	Message: "Your own notebook is only yours, so nobody else can be in it. Make another notebook to work with others."}

// ErrPersonal is errPersonal, for what sync refuses.
func ErrPersonal() error { return errPersonal }

// notPersonal refuses what brings someone else into a personal notebook.
func notPersonal(ctx context.Context, q store.Queries, notebookID string) error {
	ws, err := q.GetNotebook(ctx, notebookID)
	if err == nil && ws.IsPersonal {
		err = errPersonal
	}
	return err
}

// CreateNotebook makes a shared notebook owned by the user.
func (s *Service) CreateNotebook(ctx context.Context, userID, name string) (NotebookSummary, error) {
	return s.createNotebook(ctx, userID, name, "")
}

// MovedNotebook makes the notebook that is to take one from another Preston, whose ID there
// is from. Asked again, as after a move that stopped halfway, it is the one made then. It
// has no templates of its own, as those come along.
func (s *Service) MovedNotebook(ctx context.Context, userID, name, from string) (NotebookSummary, error) {
	if from == "" || len(from) > 64 {
		return NotebookSummary{}, fail(Invalid, "movedFrom is the ID of a notebook.")
	}
	return s.createNotebook(ctx, userID, name, from)
}

func (s *Service) createNotebook(ctx context.Context, userID, name, movedFrom string) (NotebookSummary, error) {
	name, err := cleanName(name, "Notebook name")
	if err != nil {
		return NotebookSummary{}, err
	}
	id := newID()
	if movedFrom != "" {
		there, free, err := s.takenBefore(ctx, userID, movedFrom)
		if err != nil {
			return NotebookSummary{}, err
		}
		if there != nil {
			return *there, nil
		}
		id = free
	}
	slug := slugFor(name)
	err = s.st.InTx(ctx, func(q store.Queries) error {
		now := store.Now()
		if err := q.CreateNotebook(ctx, sqlitedb.CreateNotebookParams{ID: id, Name: name, Slug: slug, IsPersonal: false, Now: now}); err != nil {
			return err
		}
		if movedFrom == "" {
			if err := notetemplates.Add(ctx, q, id, now); err != nil {
				return err
			}
		}
		return q.CreateMembership(ctx, sqlitedb.CreateMembershipParams{NotebookID: id, UserID: userID, Role: string(authz.Owner), Now: now})
	})
	if err == nil {
		s.events.MembershipChanged(userID)
	}
	return NotebookSummary{ID: id, Name: name, Slug: slug, IsPersonal: false, Role: string(authz.Owner)}, err
}

// takenBefore is the notebook that the user made for one from another Preston, if they
// still own it, or the ID that it is to have.
func (s *Service) takenBefore(ctx context.Context, userID, from string) (*NotebookSummary, string, error) {
	for n := 1; ; n++ {
		id := uuid.NewHash(sha256.New(), uuid.Nil, fmt.Appendf(nil, "moved notebook\n%s\n%s\n%d", userID, from, n), 8).String()
		ws, err := s.st.GetNotebook(ctx, id)
		if errors.Is(err, sql.ErrNoRows) {
			// Free, unless it was deleted since.
			if used, err := s.st.CountNotebooksByID(ctx, id); err != nil || used == 0 {
				return nil, id, err
			}
			continue
		}
		if err != nil {
			return nil, "", err
		}
		m, err := s.st.GetMembership(ctx, sqlitedb.GetMembershipParams{NotebookID: id, UserID: userID})
		if errors.Is(err, sql.ErrNoRows) || err == nil && m.Role != string(authz.Owner) {
			continue // somebody else's now
		}
		if err != nil {
			return nil, "", err
		}
		return &NotebookSummary{ID: id, Name: ws.Name, Slug: ws.Slug, Role: m.Role}, "", nil
	}
}

// RenameNotebook changes a notebook's name.
func (s *Service) RenameNotebook(ctx context.Context, userID, notebookID, name string) error {
	name, err := cleanName(name, "Notebook name")
	if err != nil {
		return err
	}
	if _, _, err := s.access(ctx, s.st, userID, notebookID, authz.RenameNotebook); err != nil {
		return err
	}
	return s.st.RenameNotebook(ctx, sqlitedb.RenameNotebookParams{ID: notebookID, Name: name, Now: store.Now()})
}

// DeleteNotebook removes a shared notebook. A personal notebook stays
// as long as its user does.
func (s *Service) DeleteNotebook(ctx context.Context, userID, notebookID string) error {
	ws, _, err := s.access(ctx, s.st, userID, notebookID, authz.DeleteNotebook)
	if err != nil {
		return err
	}
	if ws.IsPersonal {
		return fail(Invalid, "Your own notebook can't be deleted.")
	}
	members, err := s.st.ListMemberIDs(ctx, notebookID)
	if err != nil {
		return err
	}
	// A private subnotebook is its owner's, and does not go with the notebook. If
	// the rest fails, those are in their owners' own notebooks already, and
	// trying again deletes what is left. What is in someone's Unfiled goes to
	// their own notebook too, as this one is deleted.
	if s.content != nil {
		if err := s.content.ReturnPrivateSubnotebooks(ctx, notebookID, userID); err != nil {
			return err
		}
	}
	end := func(q store.Queries) error {
		return q.DeleteNotebook(ctx, sqlitedb.DeleteNotebookParams{ID: notebookID, Now: store.NullNow()})
	}
	if s.content != nil {
		err = s.content.EndNotebook(ctx, notebookID, end)
	} else {
		err = s.st.InTx(ctx, end)
	}
	if err != nil {
		return err
	}
	for _, id := range members {
		s.events.AccessChanged(notebookID, id)
	}
	s.events.MembershipChanged(members...)
	return nil
}

// Members lists a notebook's members.
func (s *Service) Members(ctx context.Context, userID, notebookID string) ([]Member, error) {
	if _, _, err := s.access(ctx, s.st, userID, notebookID, authz.ViewMembers); err != nil {
		return nil, err
	}
	return s.st.ListMembers(ctx, notebookID)
}

// ChangeRole moves a member to a new role. A notebook always keeps at
// least one owner. A move to or from guest changes which subnotebooks the
// member sees, so their devices load the notebook afresh; a guest who
// moves up loses the subnotebooks given to them one by one.
func (s *Service) ChangeRole(ctx context.Context, userID, notebookID, memberID string, to authz.Role) error {
	defer s.membershipChanged(memberID)
	reset := false
	err := s.st.InTx(ctx, func(q store.Queries) error {
		// The notebook before its members, as a change that resets guests
		// takes them (LockNotebook, in queries.sql). Then the owners, so the roles read
		// below are as they stand once any other owner's change has finished
		// (see keepAnOwner).
		if err := q.LockNotebook(ctx, notebookID); err != nil {
			return err
		}
		if err := q.LockOwners(ctx, notebookID); err != nil {
			return err
		}
		ws, actor, err := s.access(ctx, q, userID, notebookID, authz.ManageMembers)
		if err != nil {
			return err
		}
		if ws.IsPersonal {
			return errPersonal
		}
		target, err := q.GetMembership(ctx, sqlitedb.GetMembershipParams{NotebookID: notebookID, UserID: memberID})
		if errors.Is(err, sql.ErrNoRows) {
			return fail(NotFound, "That person is not a member of this notebook.")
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
		if err := keepAnOwner(ctx, q, notebookID, from, to); err != nil {
			return err
		}
		if err := q.UpdateMemberRole(ctx, sqlitedb.UpdateMemberRoleParams{NotebookID: notebookID, UserID: memberID, Role: string(to)}); err != nil {
			return err
		}
		if reset = from != to && (from == authz.Guest || to == authz.Guest); !reset {
			return nil
		}
		// Subnotebooks are given to guests only. A guest who becomes a member
		// sees them all anyway, and should they become a guest again, they
		// start with none rather than with whatever they had before.
		if from == authz.Guest {
			if err := q.DeleteOpenSubnotebookAccess(ctx, sqlitedb.DeleteOpenSubnotebookAccessParams{UserID: memberID, NotebookID: notebookID}); err != nil {
				return err
			}
		}
		return store.ResetMember(ctx, q, notebookID, memberID)
	})
	if err == nil && reset {
		s.events.AccessChanged(notebookID, memberID)
		s.settle(ctx, notebookID, memberID)
	}
	return err
}

// settle finds a home for the subnotebooks of someone who left a notebook, or
// is a guest there now (syncer.SettleSubnotebooks), and takes what is in the Unfiled
// of someone who left to their own notebook (SettleUnfiled). They have left whatever becomes
// of it: a failure is logged, and the daily purge tries again.
func (s *Service) settle(ctx context.Context, notebookID, userID string) {
	if s.content == nil {
		return
	}
	ctx = context.WithoutCancel(ctx)
	if err := s.content.SettleSubnotebooks(ctx, notebookID); err != nil {
		s.log.Warn("finding a home for subnotebooks whose owner left", "notebook", notebookID, "err", err)
	}
	if err := s.content.SettleUnfiled(ctx, notebookID, userID); err != nil {
		s.log.Warn("taking someone's unfiled notes along", "notebook", notebookID, "err", err)
	}
}

// RemoveMember takes someone out of a notebook. Members may always remove
// themselves (leave), except the last owner.
func (s *Service) RemoveMember(ctx context.Context, userID, notebookID, memberID string) error {
	defer s.membershipChanged(memberID)
	err := s.st.InTx(ctx, func(q store.Queries) error {
		// First, as in ChangeRole; this resets nobody, so it leaves the
		// notebook be.
		if err := q.LockOwners(ctx, notebookID); err != nil {
			return err
		}
		action := authz.ManageMembers
		if memberID == userID {
			action = authz.ViewNotebook
		}
		ws, actor, err := s.access(ctx, q, userID, notebookID, action)
		if err != nil {
			return err
		}
		target, err := q.GetMembership(ctx, sqlitedb.GetMembershipParams{NotebookID: notebookID, UserID: memberID})
		if errors.Is(err, sql.ErrNoRows) {
			return fail(NotFound, "That person is not a member of this notebook.")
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
		if err := keepAnOwner(ctx, q, notebookID, from, ""); err != nil {
			return err
		}
		return s.removeMembership(ctx, q, notebookID, memberID)
	})
	if err == nil {
		// Their open sockets leave the notebook's documents now.
		s.events.AccessChanged(notebookID, memberID)
		s.settle(ctx, notebookID, memberID)
	}
	return err
}

// removeMembership takes someone out of a notebook and everything they had
// there as a member, inside the caller's transaction, once the caller has
// checked they may go.
func (s *Service) removeMembership(ctx context.Context, q store.Queries, notebookID, memberID string) error {
	if err := q.DeleteMembership(ctx, sqlitedb.DeleteMembershipParams{NotebookID: notebookID, UserID: memberID}); err != nil {
		return err
	}
	if err := q.DeleteMemberSubnotebookAccess(ctx, sqlitedb.DeleteMemberSubnotebookAccessParams{UserID: memberID, NotebookID: notebookID}); err != nil {
		return err
	}
	if err := q.DeleteMemberNotifications(ctx, sqlitedb.DeleteMemberNotificationsParams{UserID: memberID, NotebookID: notebookID}); err != nil {
		return err
	}
	if err := q.DeleteMemberApiTokenNotebooks(ctx, sqlitedb.DeleteMemberApiTokenNotebooksParams{UserID: memberID, NotebookID: notebookID}); err != nil {
		return err
	}
	if err := q.DeleteMemberAgentPlaces(ctx, sqlitedb.DeleteMemberAgentPlacesParams{UserID: memberID, NotebookID: notebookID}); err != nil {
		return err
	}
	return q.RevokeEmptyApiTokens(ctx, sqlitedb.RevokeEmptyApiTokensParams{UserID: memberID, Now: store.NullNow()})
}

// membershipChanged notifies a user; a no-op change costs one harmless
// notebook reload on their devices.
func (s *Service) membershipChanged(userID string) { s.events.MembershipChanged(userID) }

// keepAnOwner refuses a change that would leave a notebook with no owner.
// Its caller takes LockOwners first, before reading anyone's role: on
// Postgres two owners demoting or removing each other at once would each
// count two owners and leave none. Held, the second waits for the first
// to finish, then reads the roles and counts again.
func keepAnOwner(ctx context.Context, q store.Queries, notebookID string, from, to authz.Role) error {
	if from != authz.Owner || to == authz.Owner {
		return nil
	}
	n, err := q.CountOwners(ctx, notebookID)
	if err != nil {
		return err
	}
	if n <= 1 {
		return fail(Conflict, "A notebook needs at least one owner. Make someone else an owner first.")
	}
	return nil
}

// Invited is an invitation just made. Link is what to hand to the person where no
// email goes out, and empty where the link was emailed: only whoever has the address
// is to have it then.
type Invited struct {
	store.Invite
	Link string
}

// SendsEmail reports whether email goes out from this server.
func (s *Service) SendsEmail() bool { return mailer.Sends(s.mail) }

// Invite emails someone a link to join a shared notebook, or gives it to the inviter
// where no email goes out.
func (s *Service) Invite(ctx context.Context, inviter store.User, notebookID, rawEmail string, role authz.Role) (Invited, error) {
	email, err := normalizeEmail(rawEmail)
	if err != nil {
		return Invited{}, err
	}
	ws, actor, err := s.access(ctx, s.st, inviter.ID, notebookID, authz.InviteMembers)
	if err != nil {
		return Invited{}, err
	}
	if ws.IsPersonal {
		return Invited{}, errPersonal
	}
	if !role.Valid() {
		return Invited{}, fail(Invalid, "%q is not a role.", role)
	}
	if !authz.CanInviteAs(actor, role) {
		return Invited{}, fail(Forbidden, "Only an owner can invite another owner.")
	}
	if existing, err := s.st.GetUserByEmail(ctx, email); err == nil {
		_, err := s.st.GetMembership(ctx, sqlitedb.GetMembershipParams{NotebookID: notebookID, UserID: existing.ID})
		if err == nil {
			return Invited{}, fail(Conflict, "%s is already a member.", email)
		}
	}

	return s.sendInvite(ctx, inviter, invitation{
		notebookID: notebookID, email: email, role: role,
		subject: inviter.Name + " invited you to " + ws.Name + " on Preston",
		text:    inviter.Name + " invited you to join the notebook " + ws.Name + " on Preston.",
	})
}

// invitation is one to send: into a notebook, or as a guest into one subnotebook of
// it.
type invitation struct {
	notebookID, email string
	role              authz.Role
	subnotebookID     string
	subnotebookRole   authz.SubnotebookRole
	subject, text     string
}

// byHand begins the token of an invitation whose link its inviter was given. It is part of
// what is hashed, so that nobody can take it off, and still tells once email goes out.
const byHand = "by-hand-"

// sendInvite makes an invitation and emails its link.
func (s *Service) sendInvite(ctx context.Context, inviter store.User, i invitation) (Invited, error) {
	notebookID := i.notebookID
	now := store.Now()
	// Invitations go out by email under the instance's name, with words
	// the inviter chose (their name, the notebook's): a cap on how many
	// can wait keeps a notebook from sending mail in bulk.
	pending, err := s.st.ListPendingInvites(ctx, sqlitedb.ListPendingInvitesParams{NotebookID: notebookID, Now: now})
	if err != nil {
		return Invited{}, err
	}
	if len(pending) >= maxPendingInvites {
		return Invited{}, &Error{Kind: Conflict, Code: "too_many_invites",
			Message: fmt.Sprintf("This notebook has %d invitations waiting, the most it can have. Cancel some, or wait for them to be accepted.", maxPendingInvites)}
	}
	token, hash := newToken()
	if !s.SendsEmail() {
		token = byHand + token
		hash = hashToken(token)
	}
	id := newID()
	if err := s.st.CreateInvite(ctx, sqlitedb.CreateInviteParams{
		ID: id, NotebookID: notebookID, Email: i.email, Role: string(i.role), TokenHash: hash,
		InvitedBy: inviter.ID, Now: now, ExpiresAt: now.Add(inviteLifetime),
		SubnotebookID:   sql.NullString{String: i.subnotebookID, Valid: i.subnotebookID != ""},
		SubnotebookRole: sql.NullString{String: string(i.subnotebookRole), Valid: i.subnotebookRole != ""},
	}); err != nil {
		return Invited{}, err
	}
	link := s.cfg.BaseURL + "/invite?token=" + token
	err = s.mail.Send(ctx, mailer.Message{
		To: i.email, Subject: i.subject,
		Text: i.text + "\n\nOpen this link to accept:\n\n" + link + "\n\nThe invitation expires in 7 days.\n",
	})
	if err != nil {
		return Invited{}, err
	}
	invites, err := s.st.ListPendingInvites(ctx, sqlitedb.ListPendingInvitesParams{NotebookID: notebookID, Now: now})
	for _, inv := range invites {
		if inv.ID == id {
			out := Invited{Invite: inv}
			if !s.SendsEmail() {
				out.Link = link
			}
			return out, err
		}
	}
	return Invited{}, err
}

// PendingInvites lists a notebook's open invitations, but not those to a
// subnotebook whose people the one asking does not manage: they may not know of it.
func (s *Service) PendingInvites(ctx context.Context, userID, notebookID string) ([]store.Invite, error) {
	_, role, err := s.access(ctx, s.st, userID, notebookID, authz.InviteMembers)
	if err != nil {
		return nil, err
	}
	list, err := s.st.ListPendingInvites(ctx, sqlitedb.ListPendingInvitesParams{NotebookID: notebookID, Now: store.Now()})
	if err != nil {
		return nil, err
	}
	out := make([]store.Invite, 0, len(list))
	for _, inv := range list {
		ok, err := s.managesInvite(ctx, s.st, userID, notebookID, role, inv)
		if err != nil {
			return nil, err
		}
		if ok {
			out = append(out, inv)
		}
	}
	return out, nil
}

// RevokeInvite cancels an open invitation, to the notebook or to a subnotebook
// whose people the one asking manages.
func (s *Service) RevokeInvite(ctx context.Context, userID, notebookID, inviteID string) error {
	_, role, err := s.access(ctx, s.st, userID, notebookID, authz.ViewNotebook)
	if err != nil {
		return err
	}
	list, err := s.st.ListPendingInvites(ctx, sqlitedb.ListPendingInvitesParams{NotebookID: notebookID, Now: store.Now()})
	if err != nil {
		return err
	}
	i := slices.IndexFunc(list, func(inv store.Invite) bool { return inv.ID == inviteID })
	if i < 0 && !authz.Can(role, authz.InviteMembers) {
		return fail(Forbidden, "Your role in this notebook does not allow that.")
	}
	if i >= 0 {
		ok, err := s.managesInvite(ctx, s.st, userID, notebookID, role, list[i])
		if err != nil {
			return err
		}
		if !ok && !authz.Can(role, authz.InviteMembers) {
			return fail(Forbidden, "Your role in this notebook does not allow that.")
		}
		if !ok {
			return fail(NotFound, "No such invitation.")
		}
	}
	n, err := s.st.RevokeInvite(ctx, sqlitedb.RevokeInviteParams{ID: inviteID, NotebookID: notebookID, Now: store.NullNow()})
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

// AcceptInvite joins the invited notebook. Holding the link proves the
// invited address where it was emailed, and is the invitation where it was
// not, so someone new gets an account for it on the spot. A signed-in user
// joins as themselves, whatever address the invite named, as a member or
// guest: a link to run the notebook (admin, owner) is for the address it was
// sent to, since anyone it was passed on to would otherwise take the role.
// The result carries a session token only when a new account was made.
// Joining goes in the person's security log.
func (s *Service) AcceptInvite(ctx context.Context, token string, current *store.User, name string, c Client) (*SignedIn, string, error) {
	var user store.User
	var notebookID, inviterID, subnotebookID string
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
		notebookID, inviterID, subnotebookID = inv.NotebookID, inv.InvitedBy, inv.SubnotebookID.String
		// What it is to, which is all someone invited to a subnotebook is told.
		to := inv.NotebookName
		if inv.SubnotebookID.Valid {
			to = inv.SubnotebookName.String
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
				return fail(Forbidden, "This invitation is for %s, to help run %s. Sign in as %s to accept it, or ask for one to your own address.", inv.Email, inv.NotebookName, inv.Email)
			}
			user = *current
		default:
			user, err = q.GetUserByEmail(ctx, inv.Email)
			if err == nil && (strings.HasPrefix(token, byHand) || !s.SendsEmail()) {
				// The link came by hand, so holding it proves nothing of the address.
				return &Error{Kind: Forbidden, Code: "sign_in_first",
					Message: fmt.Sprintf("%s has an account here already. Sign in to it first, then join.", inv.Email)}
			}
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
		m, err := q.GetMembership(ctx, sqlitedb.GetMembershipParams{NotebookID: inv.NotebookID, UserID: user.ID})
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		here := err == nil
		if here && !inv.SubnotebookID.Valid {
			return fail(Conflict, "You are already a member of %s.", inv.NotebookName)
		}
		if n, err := q.AcceptInvite(ctx, sqlitedb.AcceptInviteParams{ID: inv.ID, Now: store.NullNow()}); err != nil {
			return err
		} else if n == 0 {
			return fail(Conflict, "This invitation was just used.")
		}
		if !here {
			m.Role = inv.Role
			if err := q.CreateMembership(ctx, sqlitedb.CreateMembershipParams{
				NotebookID: inv.NotebookID, UserID: user.ID, Role: inv.Role, Now: store.Now(),
			}); err != nil {
				return err
			}
		}
		if inv.SubnotebookID.Valid {
			if err := joinSubnotebook(ctx, q, inv, user.ID, authz.Role(m.Role)); err != nil {
				return err
			}
		}
		// Someone who was a member before may have a device that never
		// heard they left, still holding what they saw then. Their pulls
		// from before now answer 410, so it loads afresh.
		if err := store.ResetMember(ctx, q, inv.NotebookID, user.ID); err != nil {
			return err
		}
		_, err = record(ctx, q, user.ID, EventInviteAccepted, "", to, c, false, store.Now())
		return err
	})
	if err != nil {
		return nil, "", err
	}
	s.events.MembershipChanged(user.ID)
	s.events.AccessChanged(notebookID, user.ID)
	s.notices.InviteAccepted(ctx, notebookID, subnotebookID, inviterID, user.ID)
	s.peopleChanged(ctx, user.ID)
	// An existing user who is not signed in proves themselves the usual
	// way; only a brand-new account is signed in by the invite itself, and
	// not one at the organization's domains, which signs in with it alone.
	if current == nil && created {
		button, must, err := s.orgMustUse(ctx, user.Email)
		if err != nil {
			return nil, notebookID, err
		}
		if must {
			return &SignedIn{User: user, OrgButton: button, SubnotebookID: subnotebookID}, notebookID, nil
		}
		in, err := s.startSession(ctx, user, c, MethodInvite)
		if err == nil {
			in.SubnotebookID = subnotebookID
		}
		return in, notebookID, err
	}
	return &SignedIn{User: user, SubnotebookID: subnotebookID}, notebookID, nil
}
