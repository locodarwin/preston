package accounts

// Invitations to one book. Whoever manages the book's people sends them
// (authz.ManagePeople), and they say nothing of the library the book is in:
// who accepts one is a guest there, in that book. A personal library has
// guests in no other way.

import (
	"context"
	"database/sql"
	"errors"
	"slices"

	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
)

// InviteToBook emails someone a link into a book. Someone who is in its
// library already is given the role at once, and no invitation is made.
func (s *Service) InviteToBook(ctx context.Context, inviter store.User, libraryID, projectID, rawEmail string, role authz.BookRole) (*store.Invite, error) {
	email, err := normalizeEmail(rawEmail)
	if err != nil {
		return nil, err
	}
	p, _, err := s.book(ctx, s.st, inviter.ID, libraryID, projectID, authz.ManagePeople)
	if err != nil {
		return nil, err
	}
	if !role.Valid() || role == authz.BookOwner {
		return nil, fail(Invalid, "%q is not a role someone can be given in a book.", role)
	}
	if existing, err := s.st.GetUserByEmail(ctx, email); err == nil {
		_, err := s.st.GetMembership(ctx, sqlitedb.GetMembershipParams{LibraryID: libraryID, UserID: existing.ID})
		if err == nil {
			return nil, s.SetBookRole(ctx, inviter.ID, libraryID, projectID, existing.ID, role)
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	inv, err := s.sendInvite(ctx, inviter, invitation{
		libraryID: libraryID, email: email, role: authz.Guest, projectID: projectID, bookRole: role,
		subject: inviter.Name + " invited you to the book " + p.Name + " on Preston",
		text:    inviter.Name + " invited you to the book " + p.Name + " on Preston, " + bookRoleWords[role] + ".",
	})
	if err != nil {
		return nil, err
	}
	return &inv, nil
}

// bookRoleWords says what each role in a book is, for someone who may not
// have heard of any.
var bookRoleWords = map[authz.BookRole]string{
	authz.CoAuthor:  "to write it with them",
	authz.Editor:    "to edit it",
	authz.Commenter: "to read it and comment on it",
	authz.Reader:    "to read it",
}

// BookInvites lists the open invitations to a book, for whoever may send them.
func (s *Service) BookInvites(ctx context.Context, userID, libraryID, projectID string) ([]store.Invite, error) {
	if _, _, err := s.book(ctx, s.st, userID, libraryID, projectID, authz.ManagePeople); err != nil {
		return nil, err
	}
	list, err := s.st.ListPendingInvites(ctx, sqlitedb.ListPendingInvitesParams{LibraryID: libraryID, Now: store.Now()})
	if err != nil {
		return nil, err
	}
	return slices.DeleteFunc(list, func(i store.Invite) bool { return i.ProjectID.String != projectID }), nil
}

// managesInvite is whether someone may see and cancel an open invitation: one
// to a book, if they manage its people, and any other if they may invite to
// the library.
func (s *Service) managesInvite(ctx context.Context, q store.Queries, userID, libraryID string, library authz.Role, inv store.Invite) (bool, error) {
	if !inv.ProjectID.Valid {
		return authz.Can(library, authz.InviteMembers), nil
	}
	p, err := q.GetProject(ctx, inv.ProjectID.String)
	if errors.Is(err, sql.ErrNoRows) {
		return authz.Can(library, authz.InviteMembers), nil
	}
	if err != nil || p.LibraryID != libraryID {
		return false, err
	}
	role, err := roleIn(ctx, q, p, userID, library)
	return authz.CanInBook(role, authz.ManagePeople), err
}

// maySend is whether whoever sent an invitation could send it now: it is not a
// way back in for someone removed, nor to a role they no longer hold.
func maySend(ctx context.Context, q store.Queries, inv InvitePreview) (bool, error) {
	sender, err := q.GetMembership(ctx, sqlitedb.GetMembershipParams{LibraryID: inv.LibraryID, UserID: inv.InvitedBy})
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	library := authz.Role(sender.Role)
	if !inv.ProjectID.Valid {
		return authz.CanInviteAs(library, authz.Role(inv.Role)), nil
	}
	p, err := q.GetProject(ctx, inv.ProjectID.String)
	if err != nil {
		return false, err // GetPendingInvite found the project
	}
	role, err := roleIn(ctx, q, p, inv.InvitedBy, library)
	return authz.CanInBook(role, authz.ManagePeople), err
}

// joinBook gives the role of an invitation to a book to whoever accepts it,
// a member of the library already or since just now.
func joinBook(ctx context.Context, q store.Queries, inv InvitePreview, userID string, library authz.Role) error {
	p, err := q.GetProject(ctx, inv.ProjectID.String)
	if err != nil {
		return err
	}
	has, err := roleIn(ctx, q, p, userID, library)
	if err != nil {
		return err
	}
	if has.Valid() {
		return fail(Conflict, "You are already in %s.", inv.ProjectName.String)
	}
	return q.PutProjectPerson(ctx, sqlitedb.PutProjectPersonParams{
		ProjectID: p.ID, UserID: userID, Role: inv.BookRole.String, AddedBy: sql.NullString{String: inv.InvitedBy, Valid: true}, Now: store.Now(),
	})
}
