package inbound_test

import (
	"context"
	"encoding/base64"
	"fmt"
	"io"
	"log/slog"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/files"
	"github.com/locodarwin/preston/server/internal/inbound"
	"github.com/locodarwin/preston/server/internal/keyfile"
	"github.com/locodarwin/preston/server/internal/mail"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
	"github.com/locodarwin/preston/server/internal/syncer"
)

const template = "preston+{token}@example.com"

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

type outbox struct{ sent []mail.Message }

func (o *outbox) Send(_ context.Context, m mail.Message) error {
	o.sent = append(o.sent, m)
	return nil
}

// world is a Preston with two people in it, Ann and Ben, each with a notebook of their own.
type world struct {
	t    *testing.T
	ctx  context.Context
	st   *store.Store
	sync *syncer.Service
	acc  *accounts.Service
	svc  *inbound.Service
	mail *outbox
}

type person struct{ id, email, notebook, address string }

func newWorld(t *testing.T, d *db.DB) (*world, *person, *person) {
	t.Helper()
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	st := store.New(d)
	fs, err := files.New(t.TempDir())
	must(t, err)
	box := &outbox{}
	acc, err := accounts.New(st, box, log, accounts.Config{BaseURL: "http://localhost", Origin: "http://localhost", RPID: "localhost", Secrets: keyfile.At(t.TempDir())})
	must(t, err)
	w := &world{t: t, ctx: context.Background(), st: st, sync: syncer.New(st, log, nil), acc: acc, mail: box}
	w.svc = inbound.New(st, log, w.sync, fs, template)
	return w, w.person("ann"), w.person("ben")
}

func (w *world) person(name string) *person {
	p := &person{id: uuid.NewString(), email: name + "@example.org", notebook: uuid.NewString()}
	now := store.Now()
	must(w.t, w.st.CreateUser(w.ctx, sqlitedb.CreateUserParams{ID: p.id, Email: p.email, Name: name, Now: now}))
	must(w.t, w.st.CreateNotebook(w.ctx, sqlitedb.CreateNotebookParams{ID: p.notebook, Name: "My Notebook", Slug: name, IsPersonal: true, Now: now}))
	must(w.t, w.st.CreateMembership(w.ctx, sqlitedb.CreateMembershipParams{NotebookID: p.notebook, UserID: p.id, Role: "owner", Now: now}))
	w.newAddress(p)
	return p
}

func (w *world) newAddress(p *person) {
	must(w.t, w.acc.NewEmailIn(w.ctx, p.id, accounts.Client{}))
	in, err := w.acc.EmailIn(w.ctx, p.id)
	must(w.t, err)
	p.address = strings.Replace(template, "{token}", in.Token, 1)
}

func (w *world) reader(from string) *inbound.Reader {
	w.t.Helper()
	r, err := inbound.NewReader(w.svc, from, time.Hour, false)
	must(w.t, err)
	return r
}

func crlf(s string) []byte { return []byte(strings.ReplaceAll(s, "\n", "\r\n")) }

func (w *world) deliver(raw string) {
	w.t.Helper()
	_, err := w.reader("file:///nowhere").DeliverRaw(w.ctx, crlf(raw))
	must(w.t, err)
}

// rows is what a person has in their own notebook, as they see it.
func (w *world) rows(p *person, entity string) []syncer.Record {
	w.t.Helper()
	page, err := w.sync.List(w.ctx, p.id, p.notebook, entity, syncer.Query{Limit: 200})
	must(w.t, err)
	return page.Rows
}

func (w *world) outcomes(p *person) []string {
	w.t.Helper()
	in, err := w.acc.EmailIn(w.ctx, p.id)
	must(w.t, err)
	out := []string{}
	for _, m := range in.Recent {
		out = append(out, m.Outcome)
	}
	return out
}

func (w *world) wantOutcomes(p *person, want ...string) {
	w.t.Helper()
	got := w.outcomes(p)
	slices.Sort(got)
	slices.Sort(want)
	if !slices.Equal(got, want) {
		w.t.Fatalf("%s: %v, not %v", p.email, got, want)
	}
}

func simple(from, to, id string) string {
	return fmt.Sprintf("From: %s\nTo: %s\nSubject: %s\nMessage-ID: <%s@example.org>\n\nHello.\n", from, to, id, id)
}

var png = "\x89PNG\r\n\x1a\n" + strings.Repeat("x", 50)

func b64(s string) string { return base64.StdEncoding.EncodeToString([]byte(s)) }

func TestAnEmailIsANoteInUnfiled(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w, ann, ben := newWorld(t, d)
		w.deliver("From: Ann <" + ann.email + ">\nTo: " + ann.address + `
Subject: Fwd: The roof
Message-ID: <roof@example.org>
Content-Type: multipart/mixed; boundary=x

--x
Content-Type: multipart/related; boundary=y

--y
Content-Type: text/html; charset=utf-8

<p>Look at <b>this</b>:</p><p><img src="cid:pic@here" alt="The roof"></p>
--y
Content-Type: image/png; name="roof.png"
Content-ID: <pic@here>
Content-Disposition: inline
Content-Transfer-Encoding: base64

` + b64(png) + `
--y--
--x
Content-Type: application/pdf
Content-Disposition: attachment; filename="../quote.pdf"
Content-Transfer-Encoding: base64

` + b64("%PDF-") + `
--x
Content-Type: audio/mp4
Content-Disposition: attachment; filename="memo.m4a"
Content-Transfer-Encoding: base64

` + b64("sound") + `
--x
Content-Type: image/svg+xml
Content-Disposition: attachment; filename="plan.svg"

<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>
--x--
`)
		notes := w.rows(ann, "note")
		if len(notes) != 1 {
			t.Fatalf("%d notes: %v", len(notes), w.outcomes(ann))
		}
		n := notes[0].Fields
		if n["title"] != "The roof" || n["subnotebook_id"] != nil || n["unfiled_by"] != ann.id || n["created_by"] != ann.id {
			t.Errorf("%v", n)
		}
		at := map[string]string{}
		for _, f := range w.rows(ann, "note_attachment") {
			name, _ := f.Fields["filename"].(string)
			at[name] = "/api/v1/notebooks/" + ann.notebook + "/attachments/" + f.ID + "/file"
			if want := map[string]string{"roof.png": "image/png", "quote.pdf": "application/pdf", "memo.m4a": "audio/mp4", "plan.svg": "application/octet-stream"}[name]; f.Fields["mime"] != want {
				t.Errorf("%s is %v, not %q", name, f.Fields["mime"], want)
			}
		}
		want := "Look at **this**:\n\n![The roof](" + at["roof.png"] + ")\n\n[quote.pdf](" + at["quote.pdf"] + ")\n\n[memo.m4a](" + at["memo.m4a"] + " \"Audio\")\n\n[plan.svg](" + at["plan.svg"] + ")"
		if body, _ := n["body"].(string); strings.TrimSpace(body) != want {
			t.Errorf("%s\nnot\n%s", body, want)
		}
		if len(w.rows(ben, "note")) != 0 {
			t.Error("Ben has it too")
		}
	})
}

// Mail reaches the notes of whoever's address it is sent to, from whom they allow, and
// nobody else's.
func TestMailReachesNobodyElsesNotes(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w, ann, ben := newWorld(t, d)
		// Ben knows Ann's address, and Ann his: neither takes mail from the other.
		w.deliver(simple(ben.email, ann.address, "one"))
		w.deliver(simple(ann.email, ben.address, "two"))
		w.deliver(simple("stranger@example.net", ann.address, "three"))
		// Two in From is nobody.
		w.deliver(simple(ann.email+", "+ben.email, ann.address, "four"))
		w.deliver("From: " + ann.email + "\n" + simple(ben.email, ann.address, "five"))
		// The mail server says it isn't from there.
		w.deliver("Authentication-Results: mx.example.com; dmarc=fail header.from=example.org; spf=fail smtp.mailfrom=example.net\n" + simple(ann.email, ann.address, "six"))
		// Nobody's address, and one a letter off.
		w.deliver(simple(ann.email, strings.Replace(template, "{token}", strings.Repeat("a", 26), 1), "seven"))
		w.deliver(simple(ann.email, "x"+ann.address, "eight"))
		w.wantOutcomes(ann, "sender", "sender", "sender", "sender", "forged")
		w.wantOutcomes(ben, "sender")
		if a, b := w.rows(ann, "note"), w.rows(ben, "note"); len(a)+len(b) != 0 {
			t.Fatalf("%v, %v", a, b)
		}

		// Allowed by Ann alone, one message to both is a note of hers alone.
		must(t, w.acc.SetEmailSenders(w.ctx, ann.id, []string{"Boss <BOSS@example.net>"}, accounts.Client{}))
		w.deliver(simple("boss@example.net", ann.address+", "+ben.address, "both"))
		a, b := w.rows(ann, "note"), w.rows(ben, "note")
		if len(a) != 1 || len(b) != 0 {
			t.Fatalf("%v, %v", a, b)
		}
		if body, _ := a[0].Fields["body"].(string); !strings.HasPrefix(body, "Emailed by boss@example.net") {
			t.Errorf("%q", body)
		}
		// And Ben sees none of it.
		if _, err := w.sync.Get(w.ctx, ben.id, ann.notebook, "note", a[0].ID); err == nil {
			t.Error("Ben can read Ann's note")
		}
	})
}

func TestTheSameMessageOnceAndAnAddressThatEnds(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w, ann, _ := newWorld(t, d)
		w.deliver(simple(ann.email, ann.address, "once"))
		w.deliver(simple(ann.email, ann.address, "once"))
		if n := len(w.rows(ann, "note")); n != 1 {
			t.Fatalf("%d notes", n)
		}
		w.wantOutcomes(ann, "made")
		// Cut short before its line in the list, it is finished and not made again.
		must(t, w.st.DeleteInboundMailOf(w.ctx, ann.id))
		w.deliver(simple(ann.email, ann.address, "once"))
		if n := len(w.rows(ann, "note")); n != 1 {
			t.Fatalf("%d notes", n)
		}
		w.wantOutcomes(ann, "made")

		before := ann.address
		w.newAddress(ann)
		w.deliver(simple(ann.email, before, "to the old one"))
		if n := len(w.rows(ann, "note")); n != 1 || before == ann.address {
			t.Fatalf("%d notes", n)
		}
		w.deliver(simple(ann.email, ann.address, "to the new one"))
		if n := len(w.rows(ann, "note")); n != 2 {
			t.Fatalf("%d notes", n)
		}
		must(t, w.acc.EndEmailIn(w.ctx, ann.id, accounts.Client{}))
		w.deliver(simple(ann.email, ann.address, "to none"))
		if n := len(w.rows(ann, "note")); n != 2 {
			t.Fatalf("%d notes", n)
		}
		// Nobody is ever answered: the only mail is Ann's and Ben's own notices.
		for _, m := range w.mail.sent {
			if !strings.HasSuffix(m.To, "@example.org") || !strings.Contains(m.Subject, "new address") {
				t.Errorf("sent %v", m)
			}
		}
		if len(w.mail.sent) != 3 {
			t.Errorf("%d emails", len(w.mail.sent))
		}
	})
}

func TestTheLimits(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w, ann, ben := newWorld(t, d)
		// Ben's address takes so many in a day.
		for i := range inbound.MaxPerDay + 1 {
			w.deliver(simple(ben.email, ben.address, fmt.Sprint("note", i)))
		}
		if n := len(w.rows(ben, "note")); n != inbound.MaxPerDay {
			t.Errorf("%d notes", n)
		}
		// Junk is not listed without end.
		for i := range inbound.MaxRefusedDay + 5 {
			w.deliver(simple("junk@example.net", ann.address, fmt.Sprint("junk", i)))
		}
		if n := len(w.outcomes(ann)); n != inbound.MaxRefusedDay {
			t.Errorf("%d listed", n)
		}
		must(t, w.st.DeleteInboundMailOf(w.ctx, ann.id))

		// Too large, and built to be costly.
		w.deliver(simple(ann.email, ann.address, "large") + strings.Repeat("x", inbound.MaxMessage))
		deep := "From: " + ann.email + "\nTo: " + ann.address + "\nSubject: Deep\nMessage-ID: <deep@example.org>\nContent-Type: multipart/mixed; boundary=b0\n\n"
		for i := 1; i <= inbound.MaxBoundaries; i++ {
			deep += fmt.Sprintf("--b%d\nContent-Type: multipart/mixed; boundary=b%d\n\n", i-1, i)
		}
		w.deliver(deep)
		w.wantOutcomes(ann, "too_large", "too_large")

		many := "From: " + ann.email + "\nTo: " + ann.address + "\nSubject: Files\nMessage-ID: <many@example.org>\nContent-Type: multipart/mixed; boundary=x\n\n--x\nContent-Type: text/plain\n\nHello.\n"
		for i := range inbound.MaxFiles + 3 {
			many += fmt.Sprintf("--x\nContent-Type: application/pdf\nContent-Disposition: attachment; filename=f%d.pdf\n\n%%PDF-\n", i)
		}
		w.deliver(many + "--x--\n")
		notes := w.rows(ann, "note")
		if len(notes) != 1 || len(w.rows(ann, "note_attachment")) != inbound.MaxFiles {
			t.Fatalf("%d notes, %d files", len(notes), len(w.rows(ann, "note_attachment")))
		}
		if body, _ := notes[0].Fields["body"].(string); !strings.Contains(body, "3 more") {
			t.Errorf("%q", body)
		}
	})
}

// A stopped server or a busy database means trying again, not losing the mail.
func TestAnErrorIsNotARefusal(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w, ann, _ := newWorld(t, d)
		ctx, cancel := context.WithCancel(w.ctx)
		cancel()
		if _, err := w.reader("file:///nowhere").DeliverRaw(ctx, crlf(simple(ann.email, ann.address, "later"))); err == nil {
			t.Fatal("no error")
		}
		w.wantOutcomes(ann)
	})
}

func TestTheAddressIsSealed(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w, ann, ben := newWorld(t, d)
		a, err := w.st.GetInboundAddress(w.ctx, ann.id)
		must(t, err)
		token := strings.TrimSuffix(strings.TrimPrefix(ann.address, "preston+"), "@example.com")
		if !keyfile.IsSealed(a.Token) || strings.Contains(a.Token+a.TokenHash, token) {
			t.Errorf("kept as %q", a.Token)
		}
		// Turned off with the account.
		if err := w.acc.DeleteAccount(w.ctx, ben.id, ben.email); err != nil {
			t.Fatal(err)
		}
		if _, err := w.st.GetInboundAddress(w.ctx, ben.id); err == nil {
			t.Error("Ben's address is still there")
		}
		for _, bad := range []string{"nobody", "a@b, c@d", ""} {
			if err := w.acc.SetEmailSenders(w.ctx, ann.id, []string{bad}, accounts.Client{}); err == nil {
				t.Errorf("%q taken for an address", bad)
			}
		}
	})
}

func fileURL(dir string) string { return (&url.URL{Scheme: "file", Path: dir}).String() }
