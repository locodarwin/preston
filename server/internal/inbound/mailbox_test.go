package inbound_test

import (
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapserver"
	"github.com/emersion/go-imap/v2/imapserver/imapmemserver"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/inbound"
)

// mailbox is a real IMAP server, in this process.
type mailbox struct {
	t    *testing.T
	addr string
	user *imapmemserver.User
}

func newMailbox(t *testing.T) *mailbox {
	t.Helper()
	return mailboxWith(t, func(_ *imapserver.Conn, s imapserver.Session) imapserver.Session { return s })
}

// mailboxWith is a mailbox whose sessions are changed by with.
func mailboxWith(t *testing.T, with func(*imapserver.Conn, imapserver.Session) imapserver.Session) *mailbox {
	t.Helper()
	mem := imapmemserver.New()
	user := imapmemserver.NewUser("notes@example.com", "s3cret-pass")
	must(t, user.Create("INBOX", nil))
	mem.AddUser(user)
	server := imapserver.New(&imapserver.Options{
		NewSession: func(c *imapserver.Conn) (imapserver.Session, *imapserver.GreetingData, error) {
			return with(c, mem.NewSession()), nil, nil
		},
		Caps:         imap.CapSet{imap.CapIMAP4rev1: {}, imap.CapUIDPlus: {}},
		InsecureAuth: true,
	})
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	must(t, err)
	go func() { _ = server.Serve(listener) }()
	t.Cleanup(func() { _ = server.Close() })
	return &mailbox{t: t, addr: listener.Addr().String(), user: user}
}

func (b *mailbox) url(password string) string {
	return "imap://notes%40example.com:" + password + "@" + b.addr + "/INBOX?tls=none"
}

type literal struct {
	*strings.Reader
	size int64
}

func (l literal) Size() int64 { return l.size }

func (b *mailbox) add(raw string) {
	b.t.Helper()
	raw = string(crlf(raw))
	_, err := b.user.Append("INBOX", literal{strings.NewReader(raw), int64(len(raw))}, &imap.AppendOptions{Time: time.Now()})
	must(b.t, err)
}

// left is how many messages are in it, and how many of those nobody has read.
func (b *mailbox) left() (all, unread uint32) {
	b.t.Helper()
	st, err := b.user.Status("INBOX", &imap.StatusOptions{NumMessages: true, NumUnseen: true})
	must(b.t, err)
	return *st.NumMessages, *st.NumUnseen
}

func TestReadingAMailbox(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w, ann, _ := newWorld(t, d)
		box := newMailbox(t)
		// What was there before Preston was told of the mailbox stays unread by it.
		box.add(simple(ann.email, ann.address, "old"))
		r := w.reader(box.url("s3cret-pass"))
		must(t, r.CheckOnce(w.ctx))
		if n := len(w.rows(ann, "note")); n != 0 {
			t.Fatalf("%d notes from old mail", n)
		}
		box.add(simple(ann.email, ann.address, "new"))
		box.add(simple("friend@example.net", "someone@example.com", "dinner"))
		must(t, r.CheckOnce(w.ctx))
		must(t, r.CheckOnce(w.ctx))
		// After a restart too, each is read once, and nothing in the mailbox changes.
		must(t, w.reader(box.url("s3cret-pass")).CheckOnce(w.ctx))
		if n := len(w.rows(ann, "note")); n != 1 {
			t.Fatalf("%d notes", n)
		}
		if all, unread := box.left(); all != 3 || unread != 3 {
			t.Fatalf("%d left, %d unread", all, unread)
		}

		// Told to delete, it deletes what it made a note of and nothing else.
		tidy, err := inbound.NewReader(w.svc, box.url("s3cret-pass"), time.Hour, true)
		must(t, err)
		box.add(simple(ann.email, ann.address, "newer"))
		box.add(simple("stranger@example.net", ann.address, "refused"))
		must(t, tidy.CheckOnce(w.ctx))
		if all, _ := box.left(); all != 4 || len(w.rows(ann, "note")) != 2 {
			t.Fatalf("%d left, %d notes", all, len(w.rows(ann, "note")))
		}

		err = w.reader(box.url("wrong-pass-value")).CheckOnce(w.ctx)
		if err == nil || !strings.Contains(err.Error(), "refused the sign-in") || strings.Contains(err.Error(), "wrong-pass-value") {
			t.Fatalf("%v", err)
		}
		if what, err := inbound.CheckMailbox(w.ctx, box.url("s3cret-pass")); err != nil || !strings.Contains(what, "4 messages") {
			t.Fatalf("%q, %v", what, err)
		}
	})
}

func TestAFolderForTests(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w, ann, _ := newWorld(t, d)
		dir := t.TempDir()
		must(t, os.WriteFile(filepath.Join(dir, "a.eml"), crlf(simple(ann.email, ann.address, "a")), 0o600))
		must(t, w.reader(fileURL(dir)).CheckOnce(w.ctx))
		if n := len(w.rows(ann, "note")); n != 1 {
			t.Fatalf("%d notes", n)
		}
	})
}
