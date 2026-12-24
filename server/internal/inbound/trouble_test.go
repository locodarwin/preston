package inbound_test

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net"
	"regexp"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapserver"
	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/files"
	"github.com/locodarwin/preston/server/internal/inbound"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/syncer"
)

func headed(p *person, id, more string) string {
	return "From: " + p.email + "\nTo: " + p.address + "\nSubject: " + id + "\nMessage-ID: <" + id + "@example.org>\n" + more
}

const mixed = "Content-Type: multipart/mixed; boundary=x\n\n"

func aFile(name string) string {
	return "--x\nContent-Type: application/pdf\nContent-Disposition: attachment; filename=" + name + "\n\n%PDF-\n"
}

// tidying is a reader that deletes, of a mailbox it has looked in once, and the clock it goes by.
func (w *world) tidying(box *mailbox) (*inbound.Reader, func(time.Duration)) {
	w.t.Helper()
	ahead := new(atomic.Int64)
	w.svc.SetNow(func() time.Time { return store.Now().Add(time.Duration(ahead.Load())) })
	r, err := inbound.NewReader(w.svc, box.url("s3cret-pass"), time.Hour, true)
	must(w.t, err)
	must(w.t, r.CheckOnce(w.ctx))
	return r, func(d time.Duration) { ahead.Add(int64(d)) }
}

func (w *world) want(box *mailbox, what string, left, anns, bens int, ann, ben *person) {
	w.t.Helper()
	all, _ := box.left()
	if a, b := len(w.rows(ann, "note")), len(w.rows(ben, "note")); int(all) != left || a != anns || b != bens {
		w.t.Fatalf("%s: %d left, not %d; %d notes of Ann's, not %d; %d of Ben's, not %d", what, all, left, a, anns, b, bens)
	}
}

func (w *world) body(p *person) string {
	w.t.Helper()
	notes := w.rows(p, "note")
	if len(notes) != 1 {
		w.t.Fatalf("%d notes: %v", len(notes), w.outcomes(p))
	}
	body, _ := notes[0].Fields["body"].(string)
	return body
}

func TestAFullDiskLosesNoMail(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w, ann, ben := newWorld(t, d)
		fs, err := files.New(t.TempDir())
		must(t, err)
		var free atomic.Uint64
		free.Store(1 << 20)
		fs.SetFree(func() (uint64, error) { return free.Load(), nil })
		w.svc = inbound.New(w.st, slog.New(slog.NewTextHandler(io.Discard, nil)), w.sync, fs, template)
		box := newMailbox(t)
		r, wait := w.tidying(box)
		box.add(headed(ann, "file", mixed+"--x\nContent-Type: text/plain\n\nImportant.\n"+aFile("a.pdf")+"--x--\n"))
		box.add(simple(ben.email, ben.address, "words"))
		must(t, r.CheckOnce(w.ctx))
		w.want(box, "full", 1, 0, 1, ann, ben)
		w.wantOutcomes(ann)
		free.Store(1 << 40)
		wait(2 * time.Hour)
		must(t, r.CheckOnce(w.ctx))
		w.want(box, "room again", 0, 1, 1, ann, ben)
		if n := len(w.rows(ann, "note_attachment")); n != 1 {
			t.Errorf("%d files", n)
		}
	})
}

func TestMailOverTheDailyLimitWaits(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w, ann, ben := newWorld(t, d)
		box := newMailbox(t)
		r, wait := w.tidying(box)
		for i := range inbound.MaxPerDay + 2 {
			box.add(simple(ann.email, ann.address, fmt.Sprint("n", i)))
		}
		box.add(simple(ben.email, ben.address, "his"))
		must(t, r.CheckOnce(w.ctx))
		w.want(box, "over the limit", 2, inbound.MaxPerDay, 1, ann, ben)
		wait(2 * time.Hour)
		must(t, r.CheckOnce(w.ctx))
		w.want(box, "the same day", 2, inbound.MaxPerDay, 1, ann, ben)
		limited := 0
		for _, o := range w.outcomes(ann) {
			if o == inbound.RefusedLimit {
				limited++
			}
		}
		if limited != 2 {
			t.Errorf("listed %d times", limited)
		}
		wait(24 * time.Hour)
		must(t, r.CheckOnce(w.ctx))
		w.want(box, "the next day", 0, inbound.MaxPerDay+2, 1, ann, ben)
	})
}

// damaged is a session that does something else than give a whole message.
type damaged struct {
	imapserver.Session
	uid    imap.UID
	asked  *atomic.Int32
	answer func() error
}

func (d damaged) Fetch(w *imapserver.FetchWriter, set imap.NumSet, o *imap.FetchOptions) error {
	whole := len(o.BodySection) > 0 && o.BodySection[0].Specifier == imap.PartSpecifierNone
	if uids, ok := set.(imap.UIDSet); ok && uids.Contains(d.uid) && whole {
		d.asked.Add(1)
		if err := d.answer(); err != nil {
			return err
		}
	}
	return d.Session.Fetch(w, set, o)
}

func TestADamagedMessageIsPassedOver(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w, ann, ben := newWorld(t, d)
		var asked atomic.Int32
		box := mailboxWith(t, func(_ *imapserver.Conn, s imapserver.Session) imapserver.Session {
			return damaged{s, 1, &asked, func() error {
				return &imap.Error{Type: imap.StatusResponseTypeNo, Text: "message is damaged"}
			}}
		})
		r, wait := w.tidying(box)
		box.add(simple(ann.email, ann.address, "damaged"))
		box.add(simple(ben.email, ben.address, "good"))
		for range 5 {
			must(t, r.CheckOnce(w.ctx))
			w.want(box, "beside a damaged one", 1, 0, 1, ann, ben)
			wait(2 * time.Hour)
		}
		if n := asked.Load(); n != 3 {
			t.Errorf("asked for %d times", n)
		}
		w.wantOutcomes(ann, "failed")
	})
}

func TestAnOutagePassesNothingOver(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w, ann, ben := newWorld(t, d)
		var asked atomic.Int32
		box := mailboxWith(t, func(c *imapserver.Conn, s imapserver.Session) imapserver.Session {
			return damaged{s, 1, &asked, func() error {
				if asked.Load() <= 6 {
					return c.NetConn().Close()
				}
				return nil
			}}
		})
		r, wait := w.tidying(box)
		box.add(simple(ann.email, ann.address, "large"))
		box.add(simple(ben.email, ben.address, "good"))
		for i := range 6 {
			if err := r.CheckOnce(w.ctx); err == nil {
				t.Fatal("no error")
			}
			if i > 0 {
				w.want(box, "beside one that breaks the line", 1, 0, 1, ann, ben)
			}
			wait(2 * time.Hour)
		}
		must(t, r.CheckOnce(w.ctx))
		w.want(box, "in the end", 0, 1, 1, ann, ben)
		w.wantOutcomes(ann, "made")
	})
}

// A message that ends the server is tried no more than one that the mail server can't give.
func TestAMessageThatEndsTheServerIsPassedOver(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w, ann, ben := newWorld(t, d)
		box := newMailbox(t)
		r, _ := w.tidying(box)
		box.add(simple(ann.email, ann.address, "fatal"))
		for range 3 {
			// As it is when the server ends in the middle of the first message.
			raw, _, err := w.st.InstanceSetting(w.ctx, "inbound_position")
			must(t, err)
			at := map[string]any{}
			must(t, json.Unmarshal([]byte(raw), &at))
			at["trying"] = 1
			out, err := json.Marshal(at)
			must(t, err)
			must(t, w.st.SetInstanceSetting(w.ctx, "inbound_position", string(out)))
			must(t, r.CheckOnce(w.ctx))
		}
		w.want(box, "after three ends", 1, 0, 0, ann, ben)
		w.wantOutcomes(ann, "failed")
	})
}

func TestASilentServerIsHungUpOn(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w, _, _ := newWorld(t, d)
		listener, err := net.Listen("tcp", "127.0.0.1:0")
		must(t, err)
		defer func() { _ = listener.Close() }()
		go func() {
			for {
				c, err := listener.Accept()
				if err != nil {
					return
				}
				go func() {
					_, _ = fmt.Fprint(c, "* OK [CAPABILITY IMAP4rev1] hi\r\n")
					for in := bufio.NewScanner(c); in.Scan(); {
						tag, rest, _ := strings.Cut(in.Text(), " ")
						if !strings.HasPrefix(rest, "SELECT") && !strings.HasPrefix(rest, "EXAMINE") {
							_, _ = fmt.Fprintf(c, "%s OK done\r\n", tag)
						}
					}
				}()
			}
		}()
		for name, set := range map[string]func(*inbound.Reader){
			"silence":  func(r *inbound.Reader) { r.SetSilence(300 * time.Millisecond) },
			"the time": func(r *inbound.Reader) { r.SetTimeout(300 * time.Millisecond) },
		} {
			r := w.reader("imap://a:b@" + listener.Addr().String() + "/INBOX?tls=none")
			set(r)
			done := make(chan error, 1)
			go func() { done <- r.CheckOnce(w.ctx) }()
			select {
			case err := <-done:
				if err == nil {
					t.Errorf("%s: no error", name)
				}
			case <-time.After(20 * time.Second):
				t.Fatalf("%s: still waiting", name)
			}
		}
	})
}

func TestALargeMessageComesInPieces(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w, ann, ben := newWorld(t, d)
		box := newMailbox(t)
		r, _ := w.tidying(box)
		data := strings.Repeat("0123456789abcdef\n", 200_000)
		box.add(headed(ann, "large", mixed+"--x\nContent-Type: text/plain\n\nHello.\n--x\nContent-Type: application/zip\nContent-Transfer-Encoding: base64\nContent-Disposition: attachment; filename=a.zip\n\n"+
			regexp.MustCompile(".{76}").ReplaceAllString(b64(data), "$0\n")+"\n--x--\n"))
		must(t, r.CheckOnce(w.ctx))
		w.want(box, "large", 0, 1, 0, ann, ben)
		if f := w.rows(ann, "note_attachment"); len(f) != 1 || fmt.Sprint(f[0].Fields["size"]) != fmt.Sprint(len(data)) {
			t.Errorf("%v", f)
		}
	})
}

// Headers are read before anything is known of the sender, so none may cost much.
func TestCostlyHeadersAreQuick(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w, ann, _ := newWorld(t, d)
		for _, name := range []string{"Message-ID", "From", "Date", "References", "Content-ID", "Subject", "Content-Type", "Content-Disposition"} {
			for _, with := range []string{"(", "<a@b>", "a@b,", "=?utf-8?q?a?= "} {
				started := time.Now()
				w.deliver(name + ": " + strings.Repeat(with, 240_000/len(with)) + "\nTo: " + ann.address + "\n\nx\n")
				if took := time.Since(started); took > time.Second {
					t.Errorf("%s of %q took %v", name, with, took)
				}
			}
		}
	})
}

func TestWhatCannotBeReadIsSaid(t *testing.T) {
	words := "--x\nContent-Type: text/plain\n\nWords.\n"
	end := aFile("a.pdf") + "--x--\n"
	for name, c := range map[string]struct {
		more  string
		files int
		want  []string
	}{
		"a character set": {"Content-Type: text/plain; charset=x-nope\n\nWords.\n", 0, []string{"Words.", "character set"}},
		"a part's character set": {mixed + "--x\nContent-Type: text/plain; charset=x-nope\n\nWords.\n" + end, 1,
			[]string{"Words.", "character set"}},
		"an encoding": {"Content-Type: text/plain\nContent-Transfer-Encoding: x-nope\n\nWords.\n", 0, []string{"Words.", "may be wrong"}},
		"a file's encoding": {mixed + words + "--x\nContent-Type: application/zip\nContent-Transfer-Encoding: x-uuencode\nContent-Disposition: attachment; filename=z.zip\n\nfoo\n" + end, 1,
			[]string{"Words.", "could not be read: z.zip"}},
		"a part without headers": {mixed + words + "--x\nthis is no header\n\nfoo\n" + end, 1, []string{"Words.", "A part of this email could not be read"}},
		"a part in a part, left open": {mixed + "--x\nContent-Type: multipart/alternative; boundary=y\n\n--y\nContent-Type: text/plain\n\nWords.\n" + end, 1,
			[]string{"Words.", "ended before it should"}},
		"no boundary": {"Content-Type: multipart/mixed\n\nWords.\n", 0, []string{"Words.", "may be wrong"}},
		"a damaged file": {mixed + words + "--x\nContent-Type: application/zip\nContent-Transfer-Encoding: base64\nContent-Disposition: attachment; filename=z.zip\n\n" + strings.Repeat("QUJD", 20) + "!!!!" + "\n" + end, 2,
			[]string{"Words.", "as far as it could be read: z.zip"}},
		"long HTML": {"Content-Type: text/html\n\n<p>Words.</p><!--" + strings.Repeat("x", 2<<20) + "--><p>Last.</p>\n", 0, []string{"Words.", "too long to keep"}},
	} {
		t.Run(name, func(t *testing.T) {
			dbtest.Each(t, func(t *testing.T, d *db.DB) {
				w, ann, ben := newWorld(t, d)
				box := newMailbox(t)
				r, _ := w.tidying(box)
				box.add(headed(ann, "p", c.more))
				must(t, r.CheckOnce(w.ctx))
				// Kept in the mailbox, for the part that is not in the note.
				w.want(box, "read", 1, 1, 0, ann, ben)
				body := w.body(ann)
				for _, want := range c.want {
					if !strings.Contains(body, want) {
						t.Errorf("no %q in %q", want, body)
					}
				}
				if n := len(w.rows(ann, "note_attachment")); n != c.files {
					t.Errorf("%d files in %q", n, body)
				}
				// The same message once more is no more whole.
				box.add(headed(ann, "p", c.more))
				must(t, r.CheckOnce(w.ctx))
				w.want(box, "read again", 2, 1, 0, ann, ben)
			})
		})
	}
}

func TestARefusedFileLeavesNoLink(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w, ann, _ := newWorld(t, d)
		w.svc.SetAttach(func(ctx context.Context, user, notebook string, a syncer.NewAttachment) (*syncer.Row, error) {
			if a.Filename != "a.pdf" {
				return nil, apperr.New(apperr.Invalid, "no")
			}
			return w.sync.CreateAttachment(ctx, user, notebook, a)
		})
		w.deliver(headed(ann, "p", mixed+"--x\nContent-Type: text/html\n\n<p>Words <img src=\"cid:pic\"></p>\n--x\nContent-Type: image/png; name=p.png\nContent-ID: <pic>\nContent-Transfer-Encoding: base64\n\n"+b64(png)+"\n"+aFile("b.pdf")+aFile("a.pdf")+"--x--\n"))
		body := w.body(ann)
		if n := strings.Count(body, "/attachments/"); n != 1 || !strings.Contains(body, "[a.pdf](") || !strings.Contains(body, "Words") ||
			!strings.Contains(body, "could not be added to this note: b.pdf") || !strings.Contains(body, "could not be added to this note: p.png") {
			t.Errorf("%q", body)
		}
	})
}

func TestMailWithoutAMessageID(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w, ann, _ := newWorld(t, d)
		scan := func(by, words string) string {
			return "Received: " + by + "\nFrom: " + ann.email + "\nTo: " + ann.address + "\nSubject: Scan\n\n" + words + "\n"
		}
		for _, raw := range []string{scan("a", "One."), scan("a", "Second."), scan("b", "One."), scan("a", "One.")} {
			w.deliver(raw)
		}
		if n := len(w.rows(ann, "note")); n != 3 {
			t.Errorf("%d notes", n)
		}
	})
}

// Nobody can take the ID of someone's note before the message comes.
func TestANotesIDCannotBeTakenFirst(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w, ann, ben := newWorld(t, d)
		id := uuid.NewSHA1(uuid.NameSpaceOID, []byte("emailed\x00"+ann.id+"\x00shared@example.org")).String()
		_, _, err := w.sync.Write(w.ctx, ben.id, ben.notebook, syncer.Write{Entity: "note", ID: id, Mode: syncer.Create, Fields: map[string]json.RawMessage{
			"title": json.RawMessage(`"x"`), "body": json.RawMessage(`""`), "unfiled_by": json.RawMessage(`"` + ben.id + `"`), "subnotebook_id": json.RawMessage("null"),
		}})
		must(t, err)
		w.deliver(simple(ann.email, ann.address, "shared"))
		if notes := w.rows(ann, "note"); len(notes) != 1 || notes[0].ID == id {
			t.Errorf("%v", notes)
		}
	})
}
