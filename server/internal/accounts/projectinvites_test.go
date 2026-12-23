package accounts_test

import (
	"context"
	"encoding/json"
	"errors"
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
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// house is a fixture with sync behind it, and people who write notes.
type house struct {
	*fixture
	t     *testing.T
	sync  *syncer.Service
	rec   *recorder
	owner store.User
	team  string
}

func newHouse(t *testing.T, d *db.DB) *house {
	t.Helper()
	f := newFixture(t, d)
	s := &house{fixture: f, t: t, sync: syncer.New(f.st, slog.New(slog.NewTextHandler(io.Discard, nil)), nil), rec: &recorder{st: f.st}, owner: f.setup(t).User}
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

func (s *house) must(err error) {
	s.t.Helper()
	if err != nil {
		s.t.Fatal(err)
	}
}

func (s *house) join(name string, role authz.Role) store.User {
	s.t.Helper()
	in, _, err := s.svc.AcceptInvite(context.Background(), s.invite(s.t, s.owner, s.team, strings.ToLower(name)+"@example.com", role), nil, name, accounts.Client{})
	s.must(err)
	return in.User
}

func (s *house) personal(user store.User) string {
	s.t.Helper()
	id, err := s.st.PersonalLibraryOf(context.Background(), user.ID)
	s.must(err)
	return id
}

// project makes one with REST, as its maker, with a page in it.
func (s *house) project(user store.User, library, name string) string {
	s.t.Helper()
	id := uuid.NewString()
	for _, w := range []syncer.Write{
		{Entity: "project", ID: id, Mode: syncer.Create, Fields: raw(map[string]string{"name": name})},
		{Entity: "page", Mode: syncer.Create, Fields: raw(map[string]string{"project_id": id, "title": "One"})},
	} {
		if _, _, err := s.sync.Write(context.Background(), user.ID, library, w); err != nil {
			s.t.Fatal(err)
		}
	}
	return id
}

// sees is whether someone's devices hold a project.
func (s *house) sees(user store.User, library, project string) bool {
	s.t.Helper()
	snap, err := s.sync.Bootstrap(context.Background(), user.ID, library)
	if apperr.KindOf(err) == apperr.NotFound {
		return false
	}
	s.must(err)
	return slices.ContainsFunc(snap.Rows, func(r syncer.Row) bool { return r.ID == project })
}

func (s *house) ownerOf(project string) (owner, library string) {
	s.t.Helper()
	p, err := s.st.GetProject(context.Background(), project)
	s.must(err)
	return p.OwnerID.String, p.LibraryID
}

// Nobody else can be in a personal library, whoever asks and however.
func TestAPersonalLibraryRefusesPeople(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		s := newHouse(t, d)
		dana, mo := s.join("Dana", authz.Member), s.join("Mo", authz.Member)
		home := s.personal(dana)
		diary := s.project(dana, home, "The Diary")
		refused := func(what string, err error) {
			t.Helper()
			var e *accounts.Error
			if !errors.As(err, &e) || e.Kind != accounts.Forbidden || e.Code != "personal_library" {
				t.Errorf("%s: %v", what, err)
			}
		}
		sent := s.mail.count()
		for _, role := range []authz.Role{authz.Guest, authz.Member, authz.Admin, authz.Owner} {
			_, err := s.svc.Invite(ctx, dana, home, "ed@example.com", role)
			refused("inviting a "+string(role), err)
		}
		for _, email := range []string{"ed@example.com", mo.Email} {
			_, err := s.svc.InviteToProject(ctx, dana, home, diary, email, authz.Reader)
			refused("inviting "+email+" to a project", err)
		}
		refused("sharing a project", s.svc.ShareProject(ctx, dana.ID, home, diary, mo.ID, true))
		refused("giving a role", s.svc.SetProjectRole(ctx, dana.ID, home, diary, mo.ID, authz.Reader))
		refused("making a project private", s.sync.SetPrivate(ctx, dana.ID, home, diary, true, nil))
		if err := s.sync.HandOver(ctx, dana.ID, home, diary, mo.ID); accounts.KindOf(err) != accounts.Invalid {
			t.Errorf("handing a project over: %v", err)
		}
		// Someone who got in some other way, as by hand in the database, is not
		// given more.
		s.must(s.st.CreateMembership(ctx, sqlitedb.CreateMembershipParams{LibraryID: home, UserID: mo.ID, Role: "guest", Now: store.Now()}))
		refused("changing a role", s.svc.ChangeRole(ctx, dana.ID, home, mo.ID, authz.Member))
		if s.sees(mo, home, diary) || s.mail.count() != sent {
			t.Error("a refusal let someone in, or sent an email")
		}
		wantKind(t, s.svc.RemoveMember(ctx, dana.ID, home, dana.ID), accounts.Invalid)
		wantKind(t, s.svc.DeleteLibrary(ctx, dana.ID, home), accounts.Invalid)
		s.must(s.svc.RenameLibrary(ctx, dana.ID, home, "Dana's own"))
	})
}

// Someone can be a guest in one project of a library, and see no other.
func TestAGuestInOneProject(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		s := newHouse(t, d)
		dana := s.join("Dana", authz.Member)
		plans, diary := s.project(dana, s.team, "The Plans"), s.project(dana, s.team, "The Diary")
		inv, err := s.svc.InviteToProject(ctx, dana, s.team, plans, "ed@example.com", authz.Editor)
		s.must(err)
		if inv == nil || inv.Role != string(authz.Guest) || inv.ProjectRole.String != "editor" {
			t.Fatalf("the invitation: %+v", inv)
		}
		mail := s.mail.sent[len(s.mail.sent)-1]
		if text := mail.Subject + mail.Text; !strings.Contains(text, "The Plans") || strings.Contains(text, "Harbor Press") || !strings.Contains(text, "to write in it") {
			t.Errorf("the email: %s", text)
		}
		token := s.mail.lastToken(t)
		preview, err := s.svc.PreviewInvite(ctx, token)
		if err != nil || preview.ProjectName.String != "The Plans" {
			t.Errorf("the preview: %+v, %v", preview, err)
		}
		in, library, err := s.svc.AcceptInvite(ctx, token, nil, "Ed", accounts.Client{})
		s.must(err)
		ed := in.User
		if library != s.team || in.ProjectID != plans {
			t.Errorf("joined %s, %s", library, in.ProjectID)
		}
		if !s.sees(ed, s.team, plans) || s.sees(ed, s.team, diary) {
			t.Errorf("Ed sees the plans: %v, the diary: %v", s.sees(ed, s.team, plans), s.sees(ed, s.team, diary))
		}
		s.must(s.svc.RemoveMember(ctx, ed.ID, s.team, ed.ID))
		if s.sees(ed, s.team, plans) {
			t.Error("Ed left and still sees the project")
		}
		// The next one's account goes: the project is not theirs to take along.
		_, err = s.svc.InviteToProject(ctx, dana, s.team, plans, "flo@example.com", authz.Reader)
		s.must(err)
		next, _, err := s.svc.AcceptInvite(ctx, s.mail.lastToken(t), nil, "Flo", accounts.Client{})
		s.must(err)
		s.must(s.svc.DeleteAccount(ctx, next.User.ID, next.User.Email))
		if !s.sees(dana, s.team, diary) || !s.sees(dana, s.team, plans) {
			t.Fatal("a guest's deleted account took a library along")
		}
	})
}

// What is in someone's Unfiled goes home with them as they leave or are removed,
// or as the library is deleted; with their account it is deleted, and they are
// told how much there is first.
func TestUnfiledWhenPeopleGo(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		s := newHouse(t, d)
		note := func(user store.User, library, title string) string {
			rec, _, err := s.sync.Write(ctx, user.ID, library, syncer.Write{Entity: "page", Mode: syncer.Create, Fields: raw(map[string]string{"title": title, "body": "Only mine."})})
			s.must(err)
			return rec.ID
		}
		left, removed, stays, gone := s.join("Lena", authz.Member), s.join("Remy", authz.Guest), s.join("Stan", authz.Member), s.join("Gina", authz.Member)
		of := map[string]string{}
		for _, u := range []store.User{left, removed, stays, gone} {
			of[u.ID] = note(u, s.team, "Of "+u.Name)
		}
		s.must(s.svc.RemoveMember(ctx, left.ID, s.team, left.ID))
		s.must(s.svc.RemoveMember(ctx, s.owner.ID, s.team, removed.ID))
		for _, u := range []store.User{left, removed} {
			if !s.sees(u, s.personal(u), of[u.ID]) {
				t.Errorf("what %s wrote is not in their own library", u.Name)
			}
		}
		if s.sees(s.owner, s.team, of[left.ID]) || !s.sees(stays, s.team, of[stays.ID]) {
			t.Error("the library shows what is not the reader's, or lost what is")
		}

		note(gone, s.team, "Another")
		note(gone, s.personal(gone), "At home")
		if n, err := s.svc.DeletedUnfiled(ctx, gone.ID, func(string) bool { return true }); err != nil || n != 2 {
			t.Errorf("before deleting the account %d are counted, %v; want 2", n, err)
		}
		if n, err := s.svc.DeletedUnfiled(ctx, gone.ID, func(string) bool { return false }); err != nil || n != 0 {
			t.Errorf("a library not asked about counts %d, %v", n, err)
		}
		s.must(s.svc.DeleteAccount(ctx, gone.ID, gone.Email))
		count := func(where, id string) int {
			var n int
			s.must(d.QueryRowContext(ctx, rebind(d, "SELECT COUNT(*) FROM pages WHERE "+where+" = ?"), id).Scan(&n))
			return n
		}
		if n := count("unfiled_by", gone.ID); n != 0 {
			t.Errorf("%d unfiled pages outlived the account", n)
		}

		s.must(s.svc.DeleteLibrary(ctx, s.owner.ID, s.team))
		if !s.sees(stays, s.personal(stays), of[stays.ID]) {
			t.Error("a member's unfiled page went with the library")
		}
	})
}

// Invitations to a private project are its owner's business alone.
func TestInvitationsToAPrivateProject(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		s := newHouse(t, d)
		dana, mo, gus := s.join("Dana", authz.Member), s.join("Mo", authz.Member), s.join("Gus", authz.Guest)
		project := s.project(dana, s.team, "Secret Harbor")
		s.must(s.sync.SetPrivate(ctx, dana.ID, s.team, project, true, nil))

		_, err := s.svc.InviteToProject(ctx, s.owner, s.team, project, "x@example.com", authz.Reader)
		wantKind(t, err, accounts.NotFound)
		_, err = s.svc.InviteToProject(ctx, dana, s.team, project, "x@example.com", authz.ProjectOwner)
		wantKind(t, err, accounts.Invalid)
		inv, err := s.svc.InviteToProject(ctx, dana, s.team, project, "x@example.com", authz.Commenter)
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
		if list, err := s.svc.ProjectInvites(ctx, dana.ID, s.team, project); err != nil || len(list) != 1 {
			t.Errorf("the project's owner is shown %v, %v", list, err)
		}

		// It dies with the sender's right to send it.
		s.must(s.sync.HandOver(ctx, dana.ID, s.team, project, mo.ID))
		_, _, err = s.svc.AcceptInvite(ctx, token, nil, "X", accounts.Client{})
		wantKind(t, err, accounts.NotFound)
		if strings.Contains(err.Error(), "Harbor Press") {
			t.Errorf("the refusal names the library: %v", err)
		}
		s.must(s.sync.HandOver(ctx, mo.ID, s.team, project, dana.ID))

		// Someone in the library is in at once, a member and a guest; and a
		// link works for one who is there already.
		sent := s.mail.count()
		for _, u := range []store.User{mo, gus} {
			inv, err := s.svc.InviteToProject(ctx, dana, s.team, project, u.Email, authz.Reader)
			if err != nil || inv != nil || !s.sees(u, s.team, project) {
				t.Errorf("inviting %s, who is in the library: %v, %v", u.Name, inv, err)
			}
		}
		if s.mail.count() != sent {
			t.Error("an email went out for someone who is in already")
		}
		_, _, err = s.svc.AcceptInvite(ctx, token, &gus, "", accounts.Client{})
		wantKind(t, err, accounts.Conflict)
		if _, _, err := s.svc.AcceptInvite(ctx, token, &s.owner, "", accounts.Client{}); err != nil || !s.sees(s.owner, s.team, project) {
			t.Errorf("the library's owner accepts: %v", err)
		}

		// A guest who becomes a member keeps what they have in a private project.
		s.must(s.svc.ChangeRole(ctx, s.owner.ID, s.team, gus.ID, authz.Member))
		if !s.sees(gus, s.team, project) {
			t.Error("becoming a member took a private project away")
		}
	})
}

// What becomes of someone's projects as they leave a library, lose their
// account, or the library goes.
func TestProjectsWhenPeopleGo(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		s := newHouse(t, d)
		dana, mo := s.join("Dana", authz.Member), s.join("Mo", authz.Member)
		open, alone, shared := s.project(dana, s.team, "Open"), s.project(dana, s.team, "Alone"), s.project(dana, s.team, "Shared")
		s.must(s.sync.SetPrivate(ctx, dana.ID, s.team, alone, true, nil))
		s.must(s.sync.SetPrivate(ctx, dana.ID, s.team, shared, true, []string{mo.ID}))
		s.must(s.svc.RemoveMember(ctx, s.owner.ID, s.team, dana.ID))
		if owner, _ := s.ownerOf(open); owner != s.owner.ID {
			t.Error("an open project did not go to the library's owner")
		}
		if owner, library := s.ownerOf(alone); owner != dana.ID || library != s.personal(dana) || !s.sees(dana, library, alone) {
			t.Error("a private project did not go with its owner")
		}
		if owner, _ := s.ownerOf(shared); owner != mo.ID {
			t.Error("a private project did not go to its editor")
		}

		// Mo is told what deleting the account does, and it does that.
		mine := s.project(mo, s.team, "Mine")
		s.must(s.sync.SetPrivate(ctx, mo.ID, s.team, mine, true, nil))
		gia := s.join("Gia", authz.Member)
		s.must(s.svc.SetProjectRole(ctx, mo.ID, s.team, shared, gia.ID, authz.Editor))
		list, err := s.svc.DeletedProjects(ctx, mo.ID)
		s.must(err)
		if len(list) != 2 || list[0].Name != "Mine" || list[0].PassesOn || list[1].Name != "Shared" || !list[1].PassesOn {
			t.Errorf("shown before deleting: %+v", list)
		}
		s.must(s.svc.DeleteAccount(ctx, mo.ID, mo.Email))
		if _, err := s.st.GetProject(ctx, mine); err == nil {
			t.Error("a private project nobody else is in outlived its owner")
		}
		if owner, _ := s.ownerOf(shared); owner != gia.ID {
			t.Error("the shared one did not pass to its editor")
		}

		// The library goes, and Gia's private project does not go with it.
		s.must(s.svc.DeleteLibrary(ctx, s.owner.ID, s.team))
		if owner, library := s.ownerOf(shared); owner != gia.ID || library != s.personal(gia) {
			t.Error("a private project went with the library")
		}
	})
}

// Someone who left is named only to those who see something they did.
func TestFormerMembersAreThoseWhoseWorkOneSees(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		s := newHouse(t, d)
		dana, eli, gus, mo := s.join("Dana", authz.Member), s.join("Eli", authz.Guest), s.join("Gus", authz.Guest), s.join("Mo", authz.Member)
		project := s.project(dana, s.team, "Secret Harbor")
		s.must(s.sync.SetPrivate(ctx, dana.ID, s.team, project, true, nil))
		s.must(s.svc.SetProjectRole(ctx, dana.ID, s.team, project, eli.ID, authz.Editor))
		s.must(s.svc.SetProjectRole(ctx, dana.ID, s.team, project, gus.ID, authz.Reader))
		if _, err := s.sync.CreateFile(ctx, eli.ID, s.team, syncer.NewFile{ProjectID: project, Name: "map.pdf", Mime: "application/pdf", StorageKey: "k", Size: 1}, syncer.Limits{}); err != nil {
			t.Fatal(err)
		}
		s.must(s.svc.RemoveMember(ctx, eli.ID, s.team, eli.ID))
		for _, c := range []struct {
			who  store.User
			want int
		}{{dana, 1}, {mo, 0}, {s.owner, 0}, {gus, 1}} {
			if list, err := s.svc.FormerMembers(ctx, c.who.ID, s.team); err != nil || len(list) != c.want {
				t.Errorf("%s is told of %v, %v; want %d", c.who.Name, list, err, c.want)
			}
		}
	})
}
