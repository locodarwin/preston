package accounts

// Invitations to one subnotebook. Whoever manages its people sends them
// (authz.ManagePeople), and they say nothing of the notebook it is in: who
// accepts one is a guest there, in that subnotebook. A personal notebook has none.

import (
	"context"
	"database/sql"
	"errors"
	"slices"

	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
)

// InviteToSubnotebook emails someone a link into a subnotebook. Someone who is in its
// notebook already is given the role at once, and no invitation is made.
func (s *Service) InviteToSubnotebook(ctx context.Context, inviter store.User, notebookID, subnotebookID, rawEmail string, role authz.SubnotebookRole) (*store.Invite, error) {
	email, err := normalizeEmail(rawEmail)
	if err != nil {
		return nil, err
	}
	p, _, err := s.subnotebook(ctx, s.st, inviter.ID, notebookID, subnotebookID, authz.ManagePeople)
	if err != nil {
		return nil, err
	}
	if err := notPersonal(ctx, s.st, notebookID); err != nil {
		return nil, err
	}
	if !role.Valid() || role == authz.SubnotebookOwner {
		return nil, fail(Invalid, "%q is not a role someone can be given in a subnotebook.", role)
	}
	if existing, err := s.st.GetUserByEmail(ctx, email); err == nil {
		_, err := s.st.GetMembership(ctx, sqlitedb.GetMembershipParams{NotebookID: notebookID, UserID: existing.ID})
		if err == nil {
			return nil, s.SetSubnotebookRole(ctx, inviter.ID, notebookID, subnotebookID, existing.ID, role)
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	inv, err := s.sendInvite(ctx, inviter, invitation{
		notebookID: notebookID, email: email, role: authz.Guest, subnotebookID: subnotebookID, subnotebookRole: role,
		subject: inviter.Name + " invited you to the subnotebook " + p.Name + " on Preston",
		text:    inviter.Name + " invited you to the subnotebook " + p.Name + " on Preston, " + roleWords[role] + ".",
	})
	if err != nil {
		return nil, err
	}
	return &inv, nil
}

// roleWords says what each role in a subnotebook is, for someone who may not
// have heard of any.
var roleWords = map[authz.SubnotebookRole]string{
	authz.Editor:    "to write in it with them",
	authz.Commenter: "to read it and comment on it",
	authz.Reader:    "to read it",
}

// SubnotebookInvites lists the open invitations to a subnotebook, for whoever may send them.
func (s *Service) SubnotebookInvites(ctx context.Context, userID, notebookID, subnotebookID string) ([]store.Invite, error) {
	if _, _, err := s.subnotebook(ctx, s.st, userID, notebookID, subnotebookID, authz.ManagePeople); err != nil {
		return nil, err
	}
	list, err := s.st.ListPendingInvites(ctx, sqlitedb.ListPendingInvitesParams{NotebookID: notebookID, Now: store.Now()})
	if err != nil {
		return nil, err
	}
	return slices.DeleteFunc(list, func(i store.Invite) bool { return i.SubnotebookID.String != subnotebookID }), nil
}

// managesInvite is whether someone may see and cancel an open invitation: one
// to a subnotebook, if they manage its people, and any other if they may invite to
// the notebook.
func (s *Service) managesInvite(ctx context.Context, q store.Queries, userID, notebookID string, notebook authz.Role, inv store.Invite) (bool, error) {
	if !inv.SubnotebookID.Valid {
		return authz.Can(notebook, authz.InviteMembers), nil
	}
	p, err := q.GetSubnotebook(ctx, inv.SubnotebookID.String)
	if errors.Is(err, sql.ErrNoRows) {
		return authz.Can(notebook, authz.InviteMembers), nil
	}
	if err != nil || p.NotebookID != notebookID {
		return false, err
	}
	role, err := roleIn(ctx, q, p, userID, notebook)
	return authz.CanInSubnotebook(role, authz.ManagePeople), err
}

// maySend is whether whoever sent an invitation could send it now: it is not a
// way back in for someone removed, nor to a role they no longer hold.
func maySend(ctx context.Context, q store.Queries, inv InvitePreview) (bool, error) {
	sender, err := q.GetMembership(ctx, sqlitedb.GetMembershipParams{NotebookID: inv.NotebookID, UserID: inv.InvitedBy})
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	notebook := authz.Role(sender.Role)
	if !inv.SubnotebookID.Valid {
		return authz.CanInviteAs(notebook, authz.Role(inv.Role)), nil
	}
	p, err := q.GetSubnotebook(ctx, inv.SubnotebookID.String)
	if err != nil {
		return false, err // GetPendingInvite found the subnotebook
	}
	role, err := roleIn(ctx, q, p, inv.InvitedBy, notebook)
	return authz.CanInSubnotebook(role, authz.ManagePeople), err
}

// joinSubnotebook gives the role of an invitation to a subnotebook to whoever accepts it,
// a member of the notebook already or since just now.
func joinSubnotebook(ctx context.Context, q store.Queries, inv InvitePreview, userID string, notebook authz.Role) error {
	p, err := q.GetSubnotebook(ctx, inv.SubnotebookID.String)
	if err != nil {
		return err
	}
	has, err := roleIn(ctx, q, p, userID, notebook)
	if err != nil {
		return err
	}
	if has.Valid() {
		return fail(Conflict, "You are already in %s.", inv.SubnotebookName.String)
	}
	return q.PutSubnotebookPerson(ctx, sqlitedb.PutSubnotebookPersonParams{
		SubnotebookID: p.ID, UserID: userID, Role: inv.SubnotebookRole.String, AddedBy: sql.NullString{String: inv.InvitedBy, Valid: true}, Now: store.Now(),
	})
}
