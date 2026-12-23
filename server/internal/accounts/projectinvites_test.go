package accounts_test

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// shelf is a fixture with sync behind it, and people who write books.
type shelf struct {
	*fixture
	t     *testing.T
	sync  *syncer.Service
	rec   *recorder
	owner store.User
	team  string
}

func newShelf(t *testing.T, d *db.DB) *shelf {
	t.Helper()
	f := newFixture(t, d)
	s := &shelf{fixture: f, t: t, sync: syncer.New(f.st, slog.New(slog.NewTextHandler(io.Discard, nil)), nil), rec: &recorder{}, owner: f.setup(t).User}
	f.svc.SetEvents(s.rec)
	f.svc.SetContent(s.sync)
	team, err := f.svc.CreateLibrary(context.Background(), s.owner.ID, "Harbor Press")
	s.must(err)
	s.team = team.ID
	return s
}

func raw(values map[string]string) map[string]json.RawMessage {
	out := map[string]json.RawMessage{}
	for k, v := range values {
		out[k] = json.RawMessage(strconv.Quote(v))
	}
	return out
}

func (s *shelf) must(err error) {
	s.t.Helper()
	if err != nil {
		s.t.Fatal(err)
	}
}

func (s *shelf) join(name string, role authz.Role) store.User {
	s.t.Helper()
	in, _, err := s.svc.AcceptInvite(context.Background(), s.invite(s.t, s.owner, s.team, strings.ToLower(name)+"@example.com", role), nil, name, accounts.Client{})
	s.must(err)
	return in.User
}

func (s *shelf) personal(user store.User) string {
	s.t.Helper()
	id, err := s.st.PersonalLibraryOf(context.Background(), user.ID)
	s.must(err)
	return id
}

// book makes one with REST, as its maker, with a chapter in it.
func (s *shelf) book(user store.User, library, name string) string {
	s.t.Helper()
	id := uuid.NewString()
	for _, w := range []syncer.Write{
		{Entity: "project", ID: id, Mode: syncer.Create, Fields: raw(map[string]string{"name": name, "type": "novel"})},
		{Entity: "section", Mode: syncer.Create, Fields: raw(map[string]string{"project_id": id, "kind": "chapter", "title": "One"})},
	} {
		if _, _, err := s.sync.Write(context.Background(), user.ID, library, w); err != nil {
			s.t.Fatal(err)
		}
	}
	return id
}

// sees is whether someone's devices hold a book.
func (s *shelf) sees(user store.User, library, book string) bool {
	s.t.Helper()
	snap, err := s.sync.Bootstrap(context.Background(), user.ID, library)
	if apperr.KindOf(err) == apperr.NotFound {
		return false
	}
	s.must(err)
	return slices.ContainsFunc(snap.Rows, func(r syncer.Row) bool { return r.ID == book })
}

func (s *shelf) ownerOf(book string) (owner, library string) {
	s.t.Helper()
	p, err := s.st.GetProject(context.Background(), book)
	s.must(err)
	return p.OwnerID.String, p.LibraryID
}

// Someone can be a guest in one book of a personal library, and in no other
// way be in one at all.
func TestAGuestInAPersonalLibrary(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		s := newShelf(t, d)
		dana := s.join("Dana", authz.Member)
		home := s.personal(dana)
		novel, diary := s.book(dana, home, "The Novel"), s.book(dana, home, "The Diary")

		if _, err := s.svc.Invite(ctx, dana, home, "ed@example.com", authz.Guest); accounts.KindOf(err) != accounts.Invalid {
			t.Fatalf("inviting into a personal library: %v", err)
		}
		inv, err := s.svc.InviteToBook(ctx, dana, home, novel, "ed@example.com", authz.Editor)
		s.must(err)
		if inv == nil || inv.Role != string(authz.Guest) || inv.BookRole.String != "editor" {
			t.Fatalf("the invitation: %+v", inv)
		}
		mail := s.mail.sent[len(s.mail.sent)-1]
		if text := mail.Subject + mail.Text; !strings.Contains(text, "The Novel") || strings.Contains(text, "ersonal") || !strings.Contains(text, "to edit it") {
			t.Errorf("the email: %s", text)
		}
		token := s.mail.lastToken(t)
		preview, err := s.svc.PreviewInvite(ctx, token)
		if err != nil || preview.ProjectName.String != "The Novel" {
			t.Errorf("the preview: %+v, %v", preview, err)
		}
		in, library, err := s.svc.AcceptInvite(ctx, token, nil, "Ed", accounts.Client{})
		s.must(err)
		ed := in.User
		if library != home || in.ProjectID != novel {
			t.Errorf("joined %s, %s", library, in.ProjectID)
		}
		if !s.sees(ed, home, novel) || s.sees(ed, home, diary) {
			t.Errorf("Ed sees the novel: %v, the diary: %v", s.sees(ed, home, novel), s.sees(ed, home, diary))
		}
		list, err := s.svc.Libraries(ctx, ed.ID)
		s.must(err)
		for _, l := range list {
			if l.ID == home && (l.IsPersonal || l.Name != "Shared by Dana" || l.Slug != home) {
				t.Errorf("Ed's list shows Dana's library as %+v", l)
			}
		}
		wantKind(t, s.svc.ChangeRole(ctx, dana.ID, home, ed.ID, authz.Member), accounts.Invalid)
		wantKind(t, s.svc.RemoveMember(ctx, dana.ID, home, dana.ID), accounts.Invalid)

		// Ed deletes the account: Dana's library is not Ed's to take along.
		s.must(s.svc.DeleteAccount(ctx, ed.ID, ed.Email))
		if !s.sees(dana, home, diary) || !s.sees(dana, home, novel) {
			t.Fatal("a guest's deleted account took a personal library along")
		}

		// The next guest leaves, and one more is there as Dana's account goes.
		again := func(name string) store.User {
			_, err := s.svc.InviteToBook(ctx, dana, home, novel, name+"@example.com", authz.Reader)
			s.must(err)
			in, _, err := s.svc.AcceptInvite(ctx, s.mail.lastToken(t), nil, name, accounts.Client{})
			s.must(err)
			return in.User
		}
		flo, gus := again("Flo"), again("Gus")
		s.must(s.svc.RemoveMember(ctx, flo.ID, home, flo.ID))
		if s.sees(flo, home, novel) {
			t.Error("Flo left and still sees the book")
		}
		s.rec.access = nil
		s.must(s.svc.DeleteAccount(ctx, dana.ID, dana.Email))
		if !slices.Contains(s.rec.access, home+"/"+gus.ID) {
			t.Error("a guest's devices are not told that the library is gone")
		}
	})
}

// Invitations to a private book are its owner's business alone.
func TestInvitationsToAPrivateBook(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		s := newShelf(t, d)
		dana, mo, gus := s.join("Dana", authz.Member), s.join("Mo", authz.Member), s.join("Gus", authz.Guest)
		book := s.book(dana, s.team, "Secret Harbor")
		s.must(s.sync.SetPrivate(ctx, dana.ID, s.team, book, true, nil))

		_, err := s.svc.InviteToBook(ctx, s.owner, s.team, book, "x@example.com", authz.Reader)
		wantKind(t, err, accounts.NotFound)
		_, err = s.svc.InviteToBook(ctx, dana, s.team, book, "x@example.com", authz.BookOwner)
		wantKind(t, err, accounts.Invalid)
		inv, err := s.svc.InviteToBook(ctx, dana, s.team, book, "x@example.com", authz.Commenter)
		s.must(err)
		token := s.mail.lastToken(t)
		if mail := s.mail.sent[len(s.mail.sent)-1]; strings.Contains(mail.Subject+mail.Text, "Harbor Press") {
			t.Errorf("the email names the library: %s", mail.Text)
		}
		if list, err := s.svc.PendingInvites(ctx, s.owner.ID, s.team); err != nil || len(list) != 0 {
			t.Errorf("the library's owner is shown %v, %v", list, err)
		}
		if err := s.svc.RevokeInvite(ctx, s.owner.ID, s.team, inv.ID); accounts.KindOf(err) != accounts.NotFound {
			t.Errorf("the library's owner cancels it: %v", err)
		}
		if err := s.svc.RevokeInvite(ctx, mo.ID, s.team, inv.ID); accounts.KindOf(err) != accounts.Forbidden {
			t.Errorf("a member cancels it: %v", err)
		}
		// In the words a member hears about an invitation that isn't there.
		if a, b := s.svc.RevokeInvite(ctx, mo.ID, s.team, inv.ID), s.svc.RevokeInvite(ctx, mo.ID, s.team, uuid.NewString()); a.Error() != b.Error() {
			t.Errorf("a member can tell that it is there: %q, %q", a, b)
		}
		if list, err := s.svc.BookInvites(ctx, dana.ID, s.team, book); err != nil || len(list) != 1 {
			t.Errorf("the book's owner is shown %v, %v", list, err)
		}

		// It dies with the sender's right to send it.
		s.must(s.sync.HandOver(ctx, dana.ID, s.team, book, mo.ID))
		_, _, err = s.svc.AcceptInvite(ctx, token, nil, "X", accounts.Client{})
		wantKind(t, err, accounts.NotFound)
		if strings.Contains(err.Error(), "Harbor Press") {
			t.Errorf("the refusal names the library: %v", err)
		}
		s.must(s.sync.HandOver(ctx, mo.ID, s.team, book, dana.ID))

		// Someone in the library is in at once, a member and a guest; and a
		// link works for one who is there already.
		sent := s.mail.count()
		for _, u := range []store.User{mo, gus} {
			inv, err := s.svc.InviteToBook(ctx, dana, s.team, book, u.Email, authz.Reader)
			if err != nil || inv != nil || !s.sees(u, s.team, book) {
				t.Errorf("inviting %s, who is in the library: %v, %v", u.Name, inv, err)
			}
		}
		if s.mail.count() != sent {
			t.Error("an email went out for someone who is in already")
		}
		_, _, err = s.svc.AcceptInvite(ctx, token, &gus, "", accounts.Client{})
		wantKind(t, err, accounts.Conflict)
		if _, _, err := s.svc.AcceptInvite(ctx, token, &s.owner, "", accounts.Client{}); err != nil || !s.sees(s.owner, s.team, book) {
			t.Errorf("the library's owner accepts: %v", err)
		}

		// A guest who becomes a member keeps what they have in a private book.
		s.must(s.svc.ChangeRole(ctx, s.owner.ID, s.team, gus.ID, authz.Member))
		if !s.sees(gus, s.team, book) {
			t.Error("becoming a member took a private book away")
		}
	})
}

// What becomes of someone's books as they leave a library, lose their
// account, or the library goes.
func TestBooksWhenPeopleGo(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		s := newShelf(t, d)
		dana, mo := s.join("Dana", authz.Member), s.join("Mo", authz.Member)
		open, alone, shared := s.book(dana, s.team, "Open"), s.book(dana, s.team, "Alone"), s.book(dana, s.team, "Shared")
		s.must(s.sync.SetPrivate(ctx, dana.ID, s.team, alone, true, nil))
		s.must(s.sync.SetPrivate(ctx, dana.ID, s.team, shared, true, []string{mo.ID}))
		s.must(s.svc.RemoveMember(ctx, s.owner.ID, s.team, dana.ID))
		if owner, _ := s.ownerOf(open); owner != s.owner.ID {
			t.Error("an open book did not go to the library's owner")
		}
		if owner, library := s.ownerOf(alone); owner != dana.ID || library != s.personal(dana) || !s.sees(dana, library, alone) {
			t.Error("a private book did not go with its owner")
		}
		if owner, _ := s.ownerOf(shared); owner != mo.ID {
			t.Error("a private book did not go to its co-author")
		}

		// Mo is told what deleting the account does, and it does that.
		mine := s.book(mo, s.team, "Mine")
		s.must(s.sync.SetPrivate(ctx, mo.ID, s.team, mine, true, nil))
		gia := s.join("Gia", authz.Member)
		s.must(s.svc.SetBookRole(ctx, mo.ID, s.team, shared, gia.ID, authz.CoAuthor))
		list, err := s.svc.DeletedBooks(ctx, mo.ID)
		s.must(err)
		if len(list) != 2 || list[0].Name != "Mine" || list[0].PassesOn || list[1].Name != "Shared" || !list[1].PassesOn {
			t.Errorf("shown before deleting: %+v", list)
		}
		s.must(s.svc.DeleteAccount(ctx, mo.ID, mo.Email))
		if _, err := s.st.GetProject(ctx, mine); err == nil {
			t.Error("a private book nobody else is in outlived its owner")
		}
		if owner, _ := s.ownerOf(shared); owner != gia.ID {
			t.Error("the shared one did not pass to its co-author")
		}

		// The library goes, and Gia's private book does not go with it.
		s.must(s.svc.DeleteLibrary(ctx, s.owner.ID, s.team))
		if owner, library := s.ownerOf(shared); owner != gia.ID || library != s.personal(gia) {
			t.Error("a private book went with the library")
		}
	})
}

// Someone who left is named only to those who see something they did.
func TestFormerMembersAreThoseWhoseWorkOneSees(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		s := newShelf(t, d)
		dana, eli, gus, mo := s.join("Dana", authz.Member), s.join("Eli", authz.Guest), s.join("Gus", authz.Guest), s.join("Mo", authz.Member)
		book := s.book(dana, s.team, "Secret Harbor")
		s.must(s.sync.SetPrivate(ctx, dana.ID, s.team, book, true, nil))
		s.must(s.svc.SetBookRole(ctx, dana.ID, s.team, book, eli.ID, authz.CoAuthor))
		s.must(s.svc.SetBookRole(ctx, dana.ID, s.team, book, gus.ID, authz.Reader))
		if _, err := s.sync.CreateFile(ctx, eli.ID, s.team, syncer.NewFile{ProjectID: book, Name: "map.pdf", Mime: "application/pdf", StorageKey: "k", Size: 1}, syncer.Limits{}); err != nil {
			t.Fatal(err)
		}
		s.must(s.svc.RemoveMember(ctx, eli.ID, s.team, eli.ID))
		for _, c := range []struct {
			who  store.User
			want int
		}{{dana, 1}, {mo, 0}, {s.owner, 0}, {gus, 0}} {
			if list, err := s.svc.FormerMembers(ctx, c.who.ID, s.team); err != nil || len(list) != c.want {
				t.Errorf("%s is told of %v, %v; want %d", c.who.Name, list, err, c.want)
			}
		}
	})
}
