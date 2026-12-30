package inbound

import (
	"bytes"
	"context"
	"crypto/tls"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"

	mailer "github.com/locodarwin/preston/server/internal/mail"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
)

const (
	// perCheck is how much mail one check looks at; the rest waits for the next.
	// Mail not for anyone costs only its headers, so this outpaces any flood.
	perCheck = 500
	// checkTimeout bounds one check, large messages on a slow line included, and
	// silence how long the server may take over one answer, which is a piece of
	// a message at most.
	checkTimeout = time.Hour
	silence      = 5 * time.Minute
	piece        = 1 << 20
	// slowest is the longest wait after failures. A mailbox that refuses a
	// password would otherwise be asked again every minute, and providers lock
	// accounts for that.
	slowest = 30 * time.Minute
	// positionKey holds how far through the mailbox Preston has read.
	positionKey = "inbound_position"
	// maxRefusals is how often the server is asked for a message it answers it can't
	// give, before that is passed over.
	maxRefusals = 3
	// maxWaiting is how much mail is remembered to be tried again, and maxLimited how
	// much of that is over what an address takes in a day.
	maxWaiting = 500
	maxLimited = 400
)

// position is how far through a mailbox Preston has read. Reading from a place of
// its own, and not from what is marked unread, is what lets it change nothing.
type position struct {
	Mailbox     string `json:"mailbox"`
	UIDValidity uint32 `json:"uidValidity"`
	LastUID     uint32 `json:"lastUid"`
	// Trying is the message being read, saved before: one still here at the
	// next start ended the server.
	Trying uint32 `json:"trying,omitempty"`
	// Waiting is the mail up to LastUID that is to be tried again. Nothing waits for it.
	Waiting []waiting `json:"waiting,omitempty"`
}

// waiting is one message to be tried again.
type waiting struct {
	UID uint32 `json:"uid"`
	// Tries is how often it was tried, and Refused how often the server answered
	// that it can't give it, or ended over it.
	Tries   int `json:"tries"`
	Refused int `json:"refused,omitempty"`
	// Limited says it is over what an address takes in a day.
	Limited bool `json:"limited,omitempty"`
	// Screened says that what it was refused for is listed already.
	Screened bool      `json:"screened,omitempty"`
	Since    time.Time `json:"since"`
	Next     time.Time `json:"next"`
}

func (at *position) find(uid uint32) int {
	return slices.IndexFunc(at.Waiting, func(w waiting) bool { return w.UID == uid })
}

// Status is how checking the mailbox is going, for the admin's page.
type Status struct {
	// Host is the mail server.
	Host      string
	LastCheck time.Time
	LastError string
}

// Reader checks a mailbox and delivers what it finds.
type Reader struct {
	svc    *Service
	source *url.URL
	poll   time.Duration
	delete bool
	// timeout and silence are checkTimeout and silence, but in tests.
	timeout, silence time.Duration
	// left are the files of a folder that were tried and are to be again.
	left map[string]bool

	mu     sync.Mutex
	status Status
}

// NewReader makes a reader of the mailbox the server's settings name.
func NewReader(svc *Service, imapURL string, poll time.Duration, deleteAfter bool) (*Reader, error) {
	u, err := url.Parse(imapURL)
	if err != nil {
		return nil, errors.New("imap_url is not a URL")
	}
	return &Reader{svc: svc, source: u, poll: poll, delete: deleteAfter, timeout: checkTimeout, silence: silence, left: map[string]bool{}}, nil
}

// Status says how the last check went.
func (r *Reader) Status() Status {
	r.mu.Lock()
	defer r.mu.Unlock()
	st := r.status
	st.Host = r.source.Hostname()
	return st
}

// Run checks the mailbox until ctx ends, more slowly while it keeps failing.
func (r *Reader) Run(ctx context.Context) {
	wait := r.poll
	lastPrune := time.Time{}
	for ctx.Err() == nil {
		err := r.CheckOnce(ctx)
		if ctx.Err() != nil {
			return
		}
		r.mu.Lock()
		r.status.LastCheck = r.svc.now()
		was := r.status.LastError
		r.status.LastError = ""
		if err != nil {
			r.status.LastError = err.Error()
		}
		r.mu.Unlock()
		if err != nil {
			if was != err.Error() {
				r.svc.log.Warn("email to notes: checking the mailbox failed", "err", err)
			}
			if wait = min(wait*2, slowest); wait < r.poll {
				wait = r.poll
			}
		} else {
			wait = r.poll
		}
		if time.Since(lastPrune) > 24*time.Hour {
			lastPrune = time.Now()
			if err := r.svc.Prune(ctx); err != nil {
				r.svc.log.Warn("email to notes: forgetting old mail", "err", err)
			}
		}
		select {
		case <-ctx.Done():
		case <-time.After(wait):
		}
	}
}

// CheckOnce looks in the mailbox once. It keeps a panic in reading what a stranger sent from ending the server.
func (r *Reader) CheckOnce(ctx context.Context) (err error) {
	defer func() {
		if p := recover(); p != nil {
			r.svc.log.Error("email to notes: reading the mailbox panicked", "panic", p)
			err = errors.New("reading the mailbox failed unexpectedly")
		}
	}()
	return r.check(ctx)
}

func (r *Reader) check(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, r.timeout)
	defer cancel()
	if r.source.Scheme == "file" {
		return r.checkFolder(ctx)
	}
	return r.checkIMAP(ctx)
}

// checkFolder reads .eml files from a folder, for tests and trying it out.
func (r *Reader) checkFolder(ctx context.Context) error {
	names, err := filepath.Glob(filepath.Join(folderOf(r.source), "*.eml"))
	if err != nil {
		return err
	}
	slices.Sort(names)
	var failed error
	for _, name := range names {
		if ctx.Err() != nil {
			break
		}
		got, err := r.deliverFile(ctx, name)
		if err != nil || got.waits() {
			failed = errors.Join(failed, err)
			r.left[name] = true
			continue
		}
		delete(r.left, name)
		if err := os.Remove(name); err != nil {
			return err
		}
	}
	return failed
}

func (r *Reader) deliverFile(ctx context.Context, name string) (fate, error) {
	f, err := os.Open(name)
	if err != nil {
		return fate{}, err
	}
	defer func() { _ = f.Close() }()
	info, err := f.Stat()
	if err != nil {
		return fate{}, err
	}
	head, err := io.ReadAll(io.LimitReader(f, maxHeaderRead))
	if err != nil {
		return fate{}, err
	}
	return r.deliverParts(ctx, head, info.Size(), r.left[name], func() ([]byte, error) {
		if _, err := f.Seek(0, io.SeekStart); err != nil {
			return nil, err
		}
		return io.ReadAll(io.LimitReader(f, maxMessage+1))
	})
}

// fate is what became of a message.
type fate struct {
	// made says there is a note of it, made now or before.
	made bool
	// partial says that a note lacks something of it, and failed that someone it was taken
	// for has none and won't.
	partial, failed bool
	// limited and noRoom say why it is to be tried again: an address that takes no more
	// today, or a full disk.
	limited, noRoom bool
	// screened says its headers were read, and what it was refused for listed.
	screened bool
}

func (f fate) waits() bool { return f.limited || f.noRoom }

// isKept says all of the message is in notes, so that the mail itself may go.
func (f fate) isKept() bool { return f.made && !f.partial && !f.failed && !f.waits() }

// deliverParts deals with one message: its headers first, and only if they pass,
// all of it. A message that can't be read is passed over, since it would otherwise
// stop everything after it for good. again says it was screened before.
func (r *Reader) deliverParts(ctx context.Context, head []byte, size int64, again bool, body func() ([]byte, error)) (got fate, err error) {
	var headers *Message
	var seen screening
	refuse := func(outcome string) error {
		got.failed = true
		for _, to := range seen.ok {
			if err := r.svc.refuse(ctx, to.addr, headers, outcome); err != nil {
				return err
			}
		}
		return nil
	}
	defer func() {
		if p := recover(); p != nil {
			r.svc.log.Error("email to notes: a message could not be read", "panic", p)
			err = refuse(Failed)
		}
	}()
	headers, err = parseHeaders(head, size)
	if err != nil {
		r.svc.log.Warn("email to notes: a message could not be read")
		return fate{failed: true}, nil
	}
	seen, err = r.svc.Screen(ctx, headers, again)
	got = fate{made: seen.made, partial: seen.partial, limited: seen.later, screened: err == nil}
	if len(seen.ok) == 0 || err != nil {
		return got, err
	}
	raw, err := body()
	if err != nil {
		return got, err
	}
	if checkStructure(raw) != nil {
		return got, refuse(RefusedTooLarge)
	}
	m, err := Parse(bytes.NewReader(raw))
	if err != nil {
		return got, refuse(Failed)
	}
	m.Size = size
	for _, to := range seen.ok {
		made, partial, err := r.svc.accept(ctx, to, m)
		switch {
		case err != nil && ctx.Err() == nil && noRoom(err):
			r.svc.log.Warn("email to notes: no room on the disk for a message, so it is tried again later")
			got.noRoom = true
		case err != nil:
			return got, err
		case made:
			got.made, got.partial = true, got.partial || partial
		default:
			got.failed = true
		}
	}
	return got, nil
}

// session is a mailbox signed in to. A server that says nothing for too long is hung up on,
// since the package waits for an answer without end.
type session struct {
	*imapclient.Client
	silence time.Duration
	hangUp  *time.Timer
	stop    func() bool
}

// heard says the server answered, so it has as long again for the next.
func (s *session) heard() { s.hangUp.Reset(s.silence) }

func (s *session) close() {
	s.heard()
	_ = s.Logout().Wait()
	_ = s.Close()
	s.stop()
	s.hangUp.Stop()
}

// connect signs in. Its errors never name the password; only the host is added.
func (r *Reader) connect(ctx context.Context) (*session, error) {
	host := r.source.Host
	query := r.source.Query()
	if r.source.Port() == "" {
		if r.source.Scheme == "imaps" {
			host = net.JoinHostPort(r.source.Hostname(), "993")
		} else {
			host = net.JoinHostPort(r.source.Hostname(), "143")
		}
	}
	dialer := net.Dialer{Timeout: 30 * time.Second}
	conn, err := dialer.DialContext(ctx, "tcp", host)
	if err != nil {
		return nil, &mailer.Failure{Say: "Preston couldn't reach " + host}
	}
	// A server stopping must not wait out a slow mailbox, or a silent one.
	raw := conn
	stop := context.AfterFunc(ctx, func() { _ = raw.Close() })
	hangUp := time.AfterFunc(r.silence, func() { _ = raw.Close() })
	fail := func(err error) (*session, error) {
		stop()
		hangUp.Stop()
		_ = raw.Close()
		return nil, err
	}
	config := &tls.Config{ServerName: r.source.Hostname(), MinVersion: tls.VersionTLS12}
	// For a server of one's own with a certificate no authority signed, as a
	// local bridge has; the setting says so in as many words.
	config.InsecureSkipVerify = query.Get("verify") == "off"
	options := &imapclient.Options{TLSConfig: config}
	var client *imapclient.Client
	switch {
	case r.source.Scheme == "imaps":
		tlsConn := tls.Client(conn, config)
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			return fail(&mailer.Failure{Say: "TLS with " + host + " failed", Err: err})
		}
		conn = tlsConn
		client = imapclient.New(conn, options)
	case query.Get("tls") == "none":
		client = imapclient.New(conn, options)
	default:
		if client, err = imapclient.NewStartTLS(conn, options); err != nil {
			return fail(&mailer.Failure{Say: "STARTTLS with " + host + " failed", Err: err})
		}
	}
	// What answers must be a mail server before anything it says is passed
	// on (mailer.Plainly).
	if err := client.WaitGreeting(); err != nil {
		_ = client.Close()
		return fail(&mailer.Failure{Say: host + " didn't answer as a mail server", Err: err})
	}
	password, _ := r.source.User.Password()
	if err := client.Login(r.source.User.Username(), password).Wait(); err != nil {
		_ = client.Close()
		return fail(&mailer.Failure{Say: host + " refused the sign-in; check the user and the password, or the app password"})
	}
	s := &session{Client: client, silence: r.silence, hangUp: hangUp, stop: stop}
	s.heard()
	return s, nil
}

// CheckMailbox signs in to the mailbox imap_url names and opens it to read
// only, reading nothing (preston config check). It says what it found.
func CheckMailbox(ctx context.Context, imapURL string) (string, error) {
	u, err := url.Parse(imapURL)
	if err != nil {
		return "", errors.New("imap_url is not a URL")
	}
	if u.Scheme == "file" {
		dir := folderOf(u)
		info, err := os.Stat(dir)
		if err != nil || !info.IsDir() {
			return "", &mailer.Failure{Say: dir + " is not a folder"}
		}
		return "reads .eml files from " + dir + " (for tests)", nil
	}
	r := &Reader{source: u, silence: silence}
	client, err := r.connect(ctx)
	if err != nil {
		return "", err
	}
	defer client.close()
	name := r.mailboxName()
	selected, err := client.Select(name, &imap.SelectOptions{ReadOnly: true}).Wait()
	if err != nil {
		return "", &mailer.Failure{Say: fmt.Sprintf("signed in to %s, but couldn't open the mailbox %q", u.Host, name)}
	}
	return fmt.Sprintf("signed in to %s and opened %s, with %d messages; nothing was read", u.Host, name, selected.NumMessages), nil
}

// folderOf is the folder a file:// URL names, on Windows too, where
// file:///C:/mail has the path /C:/mail.
func folderOf(u *url.URL) string {
	p := u.Path
	if len(p) >= 3 && p[0] == '/' && p[2] == ':' {
		p = p[1:]
	}
	return filepath.FromSlash(p)
}

func (r *Reader) mailboxName() string {
	name := strings.TrimPrefix(r.source.Path, "/")
	if name == "" {
		return "INBOX"
	}
	return name
}

func (r *Reader) checkIMAP(ctx context.Context) error {
	client, err := r.connect(ctx)
	if err != nil {
		return err
	}
	defer client.close()

	name := r.mailboxName()
	// Which mailbox it is, wherever it is.
	where := r.source.User.Username() + "@" + r.source.Host + "/" + name
	// Opened to read only, unless told to delete, so nothing can change it.
	selected, err := client.Select(name, &imap.SelectOptions{ReadOnly: !r.delete}).Wait()
	if err != nil {
		return fmt.Errorf("could not open the mailbox %q", name)
	}
	client.heard()
	at, known, err := r.loadPosition(ctx)
	if err != nil {
		return err
	}
	if selected.UIDNext == 0 {
		// Without it there is no telling old mail from new, and a guess either
		// skips all of it or makes notes of the whole mailbox.
		return fmt.Errorf("the mailbox %q did not say what comes next", name)
	}
	if !known || at.Mailbox != where || at.UIDValidity != selected.UIDValidity {
		// Starting out, or a mailbox rebuilt: what is there already stays
		// unread by Preston, rather than old mail all turning into notes.
		if known {
			r.svc.log.Warn("email to notes: the mailbox changed, so starting from its newest mail", "mailbox", name)
		}
		at = position{Mailbox: where, UIDValidity: selected.UIDValidity, LastUID: uint32(selected.UIDNext) - 1}
		return r.savePosition(ctx, at)
	}
	if at.Trying != 0 {
		// Reading it ended the server, or the server was ended meanwhile.
		uid := at.Trying
		if err := r.settle(ctx, client, &at, uid, fate{}, errRefused); err != nil && !errors.Is(err, errRefused) {
			return err
		}
	}
	if selected.NumMessages == 0 {
		if len(at.Waiting) == 0 {
			return nil
		}
		at.Waiting = nil
		return r.savePosition(ctx, at)
	}
	found, err := client.UIDSearch(&imap.SearchCriteria{
		UID: []imap.UIDSet{{imap.UIDRange{Start: imap.UID(at.LastUID + 1), Stop: 0}}},
	}, nil).Wait()
	if err != nil {
		return errors.New("could not search the mailbox")
	}
	client.heard()
	var uids []uint32
	for _, uid := range found.AllUIDs() {
		// A range to * also answers with the newest message, even if already read.
		if uint32(uid) > at.LastUID {
			uids = append(uids, uint32(uid))
		}
	}
	slices.Sort(uids)
	uids = uids[:min(len(uids), perCheck)]
	// What waits comes after what is new, so that it holds nobody up.
	now := r.svc.now()
	for _, w := range at.Waiting {
		if !w.Next.After(now) {
			uids = append(uids, w.UID)
		}
	}
	refused := 0
	for _, uid := range uids {
		if ctx.Err() != nil {
			break
		}
		err := r.try(ctx, client, &at, uid)
		if !errors.Is(err, errRefused) {
			refused = 0
			if err != nil {
				return err
			}
			continue
		}
		// So many one after the other is trouble with the server and not with them.
		if refused++; refused == maxRefusals {
			return errRead
		}
	}
	return nil
}

var (
	errRead = errors.New("could not read from the mailbox")
	// errRefused says the server answered that it can't give a message, over a connection
	// that is as good as before.
	errRefused = errors.New("the mail server could not hand over a message")
	errGone    = errors.New("a message went while being read")
)

// asRefused is an error of the server's: errRefused if it is about the message asked for, and
// errRead for a connection that broke or a server that is busy.
func asRefused(err error) error {
	var said *imap.Error
	if !errors.As(err, &said) || said.Type != imap.StatusResponseTypeNo && said.Type != imap.StatusResponseTypeBad {
		return errRead
	}
	switch said.Code {
	case imap.ResponseCodeUnavailable, imap.ResponseCodeInUse, imap.ResponseCodeLimit:
		return errRead
	}
	return errRefused
}

// try deals with one message, new or waiting.
func (r *Reader) try(ctx context.Context, client *session, at *position, uid uint32) error {
	at.Trying = uid
	if err := r.savePosition(ctx, *at); err != nil {
		return err
	}
	i := at.find(uid)
	got, err := r.deliverUID(ctx, client, imap.UID(uid), i >= 0 && at.Waiting[i].Screened)
	if err != nil && errors.Is(ctx.Err(), context.Canceled) {
		// Preston is stopping. It is tried again as if it never was.
		at.Trying = 0
		return errors.Join(err, r.savePosition(ctx, *at))
	}
	return r.settle(ctx, client, at, uid, got, err)
}

// settled is what becomes of a message that was tried.
type settled int

const (
	doneWith settled = iota
	tryAgain
	passOver // tried long enough
)

// settle writes down what became of a message: done with, or to be tried again. It returns
// problem, or what went wrong in here.
func (r *Reader) settle(ctx context.Context, client *session, at *position, uid uint32, got fate, problem error) error {
	now := r.svc.now()
	w := waiting{UID: uid, Since: now}
	i := at.find(uid)
	if i >= 0 {
		w = at.Waiting[i]
	}
	w.Tries++
	w.Limited = got.limited
	w.Screened = w.Screened || got.screened
	w.Next = now.Add(time.Hour)
	verdict := doneWith
	if problem != nil || got.waits() {
		verdict = tryAgain
	}
	switch {
	case errors.Is(problem, errRefused):
		w.Refused++
		if w.Tries == 1 {
			w.Next = now.Add(10 * time.Minute)
		}
		if w.Refused >= maxRefusals {
			verdict = passOver
		}
	case problem != nil && w.Tries < 3:
		// The connection or the database, and not the message's fault.
		w.Next = now
	}
	if verdict == tryAgain && now.Sub(w.Since) > keepMail {
		verdict = passOver
	}
	if i < 0 && verdict == tryAgain {
		limited := 0
		for _, other := range at.Waiting {
			if other.Limited {
				limited++
			}
		}
		switch {
		case w.Limited && problem == nil && !got.noRoom && limited >= maxLimited:
			r.svc.log.Warn("email to notes: too much mail over the daily limit, so some is left in the mailbox")
			verdict = doneWith
		case len(at.Waiting) >= maxWaiting:
			// Not passed over, so the mail after it waits too.
			at.Trying = 0
			return errors.Join(errors.New("too much mail is waiting to be tried again"), problem, r.savePosition(ctx, *at))
		}
	}
	switch {
	case verdict != tryAgain:
		if i >= 0 {
			at.Waiting = slices.Delete(at.Waiting, i, i+1)
		}
	case i >= 0:
		at.Waiting[i] = w
	default:
		at.Waiting = append(at.Waiting, w)
	}
	at.Trying = 0
	at.LastUID = max(at.LastUID, uid)
	if err := r.savePosition(ctx, *at); err != nil {
		return err
	}
	if verdict == passOver {
		r.svc.log.Warn("email to notes: a message is passed over, after trying it again and again. It stays in the mailbox", "uid", uid)
		r.giveUp(ctx, client, imap.UID(uid))
	}
	if problem == nil && r.delete && got.isKept() {
		r.remove(client, imap.UID(uid))
	}
	return problem
}

// giveUp lists a message that is passed over with whomever it was for, as far as its headers
// can still be read.
func (r *Reader) giveUp(ctx context.Context, client *session, uid imap.UID) {
	head, size, err := r.headOf(client, uid)
	if err != nil {
		return
	}
	m, err := parseHeaders(head, size)
	if err != nil {
		return
	}
	seen, err := r.svc.Screen(ctx, m, true)
	for _, to := range seen.ok {
		err = errors.Join(err, r.svc.refuse(ctx, to.addr, m, Failed))
	}
	if err != nil {
		r.svc.log.Warn("email to notes: could not list a message passed over", "err", err)
	}
}

// headOf fetches a message's headers, and its size.
func (r *Reader) headOf(client *session, uid imap.UID) ([]byte, int64, error) {
	section := &imap.FetchItemBodySection{Peek: true, Specifier: imap.PartSpecifierHeader, Partial: &imap.SectionPartial{Size: maxHeaderRead}}
	first, err := client.Fetch(imap.UIDSetNum(uid), &imap.FetchOptions{UID: true, RFC822Size: true, BodySection: []*imap.FetchItemBodySection{section}}).Collect()
	client.heard()
	if err != nil {
		return nil, 0, asRefused(err)
	}
	if len(first) == 0 {
		return nil, 0, errGone
	}
	head := first[0].FindBodySection(section)
	if head == nil {
		return nil, 0, errRefused
	}
	return head, first[0].RFC822Size, nil
}

// deliverUID deals with one message: fetching its headers, and all of it only if
// they pass, so a stranger's mail costs next to nothing however large.
func (r *Reader) deliverUID(ctx context.Context, client *session, uid imap.UID, again bool) (fate, error) {
	head, size, err := r.headOf(client, uid)
	if errors.Is(err, errGone) {
		return fate{}, nil // Since the search.
	}
	if err != nil {
		return fate{}, err
	}
	got, err := r.deliverParts(ctx, head, size, again, func() ([]byte, error) { return r.bodyOf(client, uid, size) })
	if errors.Is(err, errGone) {
		return got, nil
	}
	return got, err
}

// bodyOf fetches a whole message, a piece at a time: a line may be slow, but each piece has
// to come.
func (r *Reader) bodyOf(client *session, uid imap.UID, size int64) ([]byte, error) {
	var raw []byte
	for {
		section := &imap.FetchItemBodySection{Peek: true, Partial: &imap.SectionPartial{Offset: int64(len(raw)), Size: piece}}
		fetched, err := client.Fetch(imap.UIDSetNum(uid), &imap.FetchOptions{UID: true, BodySection: []*imap.FetchItemBodySection{section}}).Collect()
		client.heard()
		if err != nil {
			return nil, asRefused(err)
		}
		if len(fetched) == 0 {
			return nil, errGone
		}
		more := fetched[0].FindBodySection(section)
		raw = append(raw, more...)
		if len(raw) == 0 {
			return nil, errRefused
		}
		// A server may give the size otherwise than it is, or less than was asked for.
		if len(more) == 0 || len(more) < piece && int64(len(raw)) >= size || len(raw) > maxMessage {
			return raw, nil
		}
	}
}

// remove deletes a message dealt with, and only that one. Without UIDPLUS the
// only way to finish would also delete whatever else was marked for deletion,
// so it stays.
func (r *Reader) remove(client *session, uid imap.UID) {
	if !client.Caps().Has(imap.CapUIDPlus) {
		r.svc.log.Warn("email to notes: this mail server cannot delete one message alone, so mail is being kept")
		return
	}
	set := imap.UIDSetNum(uid)
	if err := client.Store(set, &imap.StoreFlags{Op: imap.StoreFlagsAdd, Silent: true, Flags: []imap.Flag{imap.FlagDeleted}}, nil).Close(); err != nil {
		r.svc.log.Warn("email to notes: could not delete a message")
		return
	}
	if err := client.UIDExpunge(set).Close(); err != nil {
		r.svc.log.Warn("email to notes: could not delete a message")
	}
	client.heard()
}

func (r *Reader) loadPosition(ctx context.Context) (position, bool, error) {
	var at position
	raw, err := r.svc.st.GetInstanceSetting(ctx, positionKey)
	if errors.Is(err, sql.ErrNoRows) {
		return at, false, nil
	}
	if err != nil {
		return at, false, err
	}
	if err := json.Unmarshal([]byte(raw), &at); err != nil {
		return at, false, nil
	}
	return at, true, nil
}

func (r *Reader) savePosition(ctx context.Context, at position) error {
	raw, err := json.Marshal(at)
	if err != nil {
		return err
	}
	return r.svc.st.UpsertInstanceSetting(context.WithoutCancel(ctx), sqlitedb.UpsertInstanceSettingParams{
		Key: positionKey, Value: string(raw), UpdatedAt: r.svc.now(),
	})
}
