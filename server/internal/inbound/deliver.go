package inbound

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"mime"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/files"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
	"github.com/locodarwin/preston/server/internal/syncer"
	"github.com/locodarwin/preston/server/internal/ydoc"
)

// What became of a message, as Settings, Email to notes lists it.
const (
	Made            = "made"
	RefusedSender   = "sender"
	RefusedAuto     = "automatic"
	RefusedSpam     = "spam"
	RefusedForged   = "forged"
	RefusedLimit    = "limit"
	RefusedTooLarge = "too_large"
	Failed          = "failed"
)

const (
	// maxPerDay is how many notes one address makes in a day.
	maxPerDay = 50
	// maxBytesPerDay is how much mail one address takes in a day, so that a stolen
	// address can't fill the disk.
	maxBytesPerDay = 200 << 20
	// maxRefusedListed is how many refusals one address lists in a day, so junk can't
	// fill the list.
	maxRefusedListed = 20
	maxSubject       = 200
	maxFromShown     = 254
	maxTitle         = 200
	keepMail         = 30 * 24 * time.Hour
	// secretKey holds what the notes' IDs are worked out with (noteID).
	secretKey = "inbound_secret"
)

// Service makes notes of mail.
type Service struct {
	st      *store.Store
	log     *slog.Logger
	sync    *syncer.Service
	files   *files.Store
	pattern *regexp.Regexp
	now     func() time.Time
	// attach adds a file's row to its note.
	attach func(ctx context.Context, userID, notebookID string, a syncer.NewAttachment) (*syncer.Row, error)

	secretMu sync.Mutex
	secret   []byte
}

// AddressPattern finds a person's token in a header, from the address the server's
// settings say theirs look like.
func AddressPattern(template string) *regexp.Regexp {
	before, after, _ := strings.Cut(template, "{token}")
	return regexp.MustCompile(`(?i)(?:^|[<\s,;:"'(])` + regexp.QuoteMeta(before) + `([a-z2-7]{26})` + regexp.QuoteMeta(after) + `(?:$|[>\s,;"')])`)
}

// New makes the service, for addresses that look like template.
func New(st *store.Store, log *slog.Logger, notes *syncer.Service, fs *files.Store, template string) *Service {
	return &Service{st: st, log: log, sync: notes, files: fs, pattern: AddressPattern(template), now: store.Now, attach: notes.CreateAttachment}
}

// screened is someone's address that takes a message, to be read in full now.
type screened struct {
	addr sqlitedb.InboundAddress
	user store.User
	// notebook is their own, whose Unfiled the note goes in.
	notebook string
	note     string
}

// screening is what a message's headers say is to become of it.
type screening struct {
	// ok is whom it is still to be made a note for.
	ok []screened
	// made says there is a note of it already, and partial that such a note lacks something.
	made, partial bool
	// later says someone's address has taken all it takes in a day.
	later bool
}

// Screen decides about a message from its headers alone, so that mail from a stranger
// never costs more than reading those. again says it was screened before, so what it is
// refused for is listed already. An error means trying again later may help.
func (s *Service) Screen(ctx context.Context, m *Message, again bool) (screening, error) {
	var out screening
	for _, token := range m.RecipientsMatching(s.pattern) {
		if err := s.screenFor(ctx, token, m, again, &out); err != nil {
			return out, err
		}
	}
	return out, nil
}

func (s *Service) screenFor(ctx context.Context, token string, m *Message, again bool, out *screening) error {
	addr, err := s.st.GetInboundAddressByHash(ctx, accounts.InboundTokenHash(token))
	if errors.Is(err, sql.ErrNoRows) {
		// An address turned off and one that never was are the same to a sender.
		return nil
	}
	if err != nil {
		return err
	}
	user, err := s.st.GetUser(ctx, addr.UserID)
	if err != nil || user.DeletedAt.Valid {
		return err
	}
	notebook, err := s.st.PersonalNotebookOf(ctx, addr.UserID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	why := ""
	switch {
	case !accepts(addr, user, m.From):
		why = RefusedSender
	case m.Automatic():
		why = RefusedAuto
	case m.Spam():
		why = RefusedSpam
	case m.Forged():
		why = RefusedForged
	case m.TooLarge:
		why = RefusedTooLarge
	}
	list := func(why string) error {
		if again {
			return nil
		}
		return s.refuse(ctx, addr, m, why)
	}
	if why != "" {
		return list(why)
	}
	// The same message always makes the same note, so one delivered again finds it was
	// made, even if it is gone since. One cut short has no line in the list, and is
	// finished now.
	note, err := s.noteID(ctx, addr.UserID, m)
	if err != nil {
		return err
	}
	was, err := s.st.InboundMailOfNote(ctx, sqlitedb.InboundMailOfNoteParams{UserID: addr.UserID, NoteID: sql.NullString{String: note, Valid: true}})
	if err == nil {
		out.made, out.partial = true, out.partial || was.Partial
		return nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	day, err := s.lately(ctx, addr)
	if err != nil {
		return err
	}
	if day.Made >= maxPerDay || day.Bytes+m.Size > maxBytesPerDay {
		out.later = true
		return list(RefusedLimit)
	}
	out.ok = append(out.ok, screened{addr: addr, user: user, notebook: notebook, note: note})
	return nil
}

func (s *Service) lately(ctx context.Context, addr sqlitedb.InboundAddress) (sqlitedb.InboundMailSinceRow, error) {
	return s.st.InboundMailSince(ctx, sqlitedb.InboundMailSinceParams{UserID: addr.UserID, Since: s.now().Add(-24 * time.Hour)})
}

// refuse lists a refusal, up to the number listed in a day.
func (s *Service) refuse(ctx context.Context, addr sqlitedb.InboundAddress, m *Message, outcome string) error {
	day, err := s.lately(ctx, addr)
	if err != nil || day.Refused >= maxRefusedListed {
		return err
	}
	return s.record(ctx, addr, m, outcome, "", false)
}

// accept makes the note of a message that passed Screen, read in full now, and says whether
// it was made and whether it lacks something of the message.
func (s *Service) accept(ctx context.Context, to screened, m *Message) (made, partial bool, err error) {
	partial, err = s.makeNote(ctx, to, m)
	if err != nil {
		// A full disk is not the message's fault (noRoom).
		if ctx.Err() != nil || apperr.KindOf(err) == 0 || noRoom(err) {
			return false, false, err
		}
		// Refused by the rules for notes, which trying again will not change.
		s.log.Warn("email to notes: a note was refused", "err", err)
		return false, false, s.refuse(ctx, to.addr, m, Failed)
	}
	// Written last, so that a delivery cut short before it is finished the next time.
	return true, partial, s.record(ctx, to.addr, m, Made, to.note, partial)
}

// noRoom says the server has no room for a file now, which may be otherwise later.
func noRoom(err error) bool { return apperr.KindOf(err) == apperr.Unavailable }

func accepts(addr sqlitedb.InboundAddress, user store.User, from string) bool {
	if from == "" {
		return false
	}
	if strings.EqualFold(from, user.Email) {
		return true
	}
	var listed []string
	_ = json.Unmarshal([]byte(addr.Senders), &listed)
	return slices.Contains(listed, from)
}

// noteID is a message's note, the same for the same message to the same person. A secret of
// this server is in it, so nobody who knows the message can take the ID first. A message
// without a Message-ID goes by all of its headers and its size.
func (s *Service) noteID(ctx context.Context, userID string, m *Message) (string, error) {
	secret, err := s.theSecret(ctx)
	if err != nil {
		return "", err
	}
	key := "id\x00" + m.MessageID
	if m.MessageID == "" {
		key = fmt.Sprintf("raw\x00%s\x00%d", m.raw, m.Size)
	}
	sum := hmac.New(sha256.New, secret)
	sum.Write([]byte("emailed\x00" + userID + "\x00" + key))
	return uuid.NewSHA1(uuid.NameSpaceOID, sum.Sum(nil)).String(), nil
}

// theSecret is what noteID mixes in, made the first time. It is kept in the database, so
// that a message is still the same note after a restore.
func (s *Service) theSecret(ctx context.Context) ([]byte, error) {
	s.secretMu.Lock()
	defer s.secretMu.Unlock()
	if s.secret == nil {
		fresh := make([]byte, 32)
		_, _ = rand.Read(fresh)
		kept, err := s.st.InitInstanceSetting(ctx, secretKey, hex.EncodeToString(fresh))
		if err != nil {
			return nil, err
		}
		s.secret = []byte(kept)
	}
	return s.secret, nil
}

// file is one that came with a message, saved and not yet named by any row.
type file struct {
	id, name, mime, key string
	size                int64
	shown               bool
}

func (f *file) isPicture() bool { return strings.HasPrefix(f.mime, "image/") }

// pictureTypes are the pictures shown in a note, by what their first bytes are and never by
// what the sender says. An SVG is not one: it is kept as a file to download.
var pictureTypes = map[string]bool{"image/png": true, "image/jpeg": true, "image/gif": true, "image/webp": true}

// typeOf is what kind of file it is.
func typeOf(a Attachment) string {
	seen := http.DetectContentType(a.Data)
	if pictureTypes[seen] {
		return seen
	}
	said, _, err := mime.ParseMediaType(a.Type)
	if err != nil || said == "application/octet-stream" || len(said) > 100 {
		said, _, _ = mime.ParseMediaType(mime.TypeByExtension(strings.ToLower(path.Ext(a.Name))))
	}
	// Anything else that is called a picture is only a file.
	if said == "" || strings.HasPrefix(said, "image/") {
		return "application/octet-stream"
	}
	return said
}

// shownName is a file's name as a note gives it.
func shownName(name string) string { return files.CleanName(plainly(name)) }

// makeNote makes a message's note and its files, and says whether something of the message
// is not in it. Every step can be done again, so a delivery cut short can be finished by
// running it once more.
func (s *Service) makeNote(ctx context.Context, to screened, m *Message) (partial bool, err error) {
	var kept []*file
	defer func() {
		// Bytes that no row came to name.
		for _, f := range kept {
			if f.key != "" {
				_ = s.files.Remove(f.key)
			}
		}
	}()
	keep := func(a Attachment) (*file, error) {
		key, size, _, err := s.files.Save(bytes.NewReader(a.Data), maxFile)
		if err != nil {
			return nil, err
		}
		f := &file{
			id:   uuid.NewSHA1(uuid.NameSpaceOID, fmt.Appendf(nil, "%s\x00file\x00%d", to.note, len(kept))).String(),
			name: shownName(a.Name), mime: typeOf(a), key: key, size: size,
		}
		kept = append(kept, f)
		return f, nil
	}
	// What of the message is not here, said at the end of the note.
	left := slices.Clone(m.Lost)
	named := map[string]*file{}
	for _, a := range m.Attachments {
		if a.Size > 0 {
			left = append(left, fmt.Sprintf("Not kept, larger than %d MB: %s (%d MB)", maxFile>>20, shownName(a.Name), a.Size>>20))
			continue
		}
		f, err := keep(a)
		if err != nil {
			return false, err
		}
		if a.ID != "" && named[a.ID] == nil {
			named[a.ID] = f
		}
	}
	if m.MoreFiles > 0 {
		left = append(left, fmt.Sprintf("Not kept, past the %d files an email can bring: %d more", maxFiles, m.MoreFiles))
	}
	address := func(f *file) string {
		return "/api/v1/notebooks/" + to.notebook + "/attachments/" + f.id + "/file"
	}

	var failed error
	r := &reader{picture: func(src string) string {
		var f *file
		if id, ok := cutFold(src, "cid:"); ok {
			if plain, err := url.PathUnescape(id); err == nil {
				id = plain
			}
			f = named[id]
		} else if a, ok := pictureIn(src); ok && len(kept) < maxFiles && failed == nil {
			f, failed = keep(a)
		}
		if f == nil || !f.isPicture() {
			return ""
		}
		f.shown = true
		return address(f)
	}}
	var body []*ydoc.Node
	if strings.TrimSpace(m.HTML) != "" {
		body = r.readHTML(m.HTML)
	}
	if failed != nil {
		return false, failed
	}
	if len(body) == 0 {
		body = r.readPlain(m.Text)
	}
	body, all := (&room{nodes: maxNodes, chars: maxChars}).cut(body)
	if (!all || r.full) && !slices.Contains(left, lostRest) {
		left = append(left, lostRest)
	}
	partial = len(left) > 0
	if r.away == 1 {
		left = append(left, "Not fetched, as it is on the web and not in the email: 1 picture")
	} else if r.away > 1 {
		left = append(left, fmt.Sprintf("Not fetched, as they are on the web and not in the email: %d pictures", r.away))
	}
	if !strings.EqualFold(m.From, to.user.Email) {
		body = slices.Insert(body, 0, para(text("Emailed by "+plainly(m.From))))
	}
	// written is the note's text, without the files in refused.
	written := func(refused []*file) string {
		out := body
		lines := left
		for _, f := range refused {
			out = without(out, address(f))
			lines = append(slices.Clone(lines), "Not kept, as it could not be added to this note: "+f.name)
		}
		out = slices.Clone(out)
		for _, f := range kept {
			switch {
			case f.shown || slices.Contains(refused, f):
			case f.isPicture():
				out = append(out, para(&ydoc.Node{Type: "image", Attrs: map[string]any{"src": address(f), "alt": f.name}}))
			case strings.HasPrefix(f.mime, "audio/"):
				// What makes a link a player (web/src/lib/docs/audioLine.ts).
				out = append(out, para(link(f.name, address(f), "Audio")))
			default:
				out = append(out, para(link(f.name, address(f), "")))
			}
		}
		for _, line := range lines {
			out = append(out, para(text(line)))
		}
		return ydoc.Markdown(ydoc.Doc(out...))
	}
	write := func(mode syncer.WriteMode, values map[string]any) error {
		fields := map[string]json.RawMessage{}
		for k, v := range values {
			raw, err := json.Marshal(v)
			if err != nil {
				return err
			}
			fields[k] = raw
		}
		_, _, err := s.sync.Write(ctx, to.user.ID, to.notebook, syncer.Write{Entity: "note", ID: to.note, Mode: mode, Fields: fields})
		return err
	}

	err = write(syncer.Create, map[string]any{"title": titleOf(m), "body": written(nil), "unfiled_by": to.user.ID, "subnotebook_id": nil})
	// There already, from a delivery that was cut short. Its text may be changed since.
	there := err != nil && apperr.KindOf(err) == apperr.Conflict
	if err != nil && !there {
		return false, err
	}
	var refused []*file
	for _, f := range kept {
		row, err := s.attach(ctx, to.user.ID, to.notebook, syncer.NewAttachment{
			ID: f.id, NoteID: to.note, Filename: f.name, Mime: f.mime, StorageKey: f.key, Size: f.size,
		})
		if err != nil && apperr.KindOf(err) != 0 {
			s.log.Warn("email to notes: a file was refused", "err", err)
			refused = append(refused, f)
			continue
		}
		if err != nil {
			// Its row may be there all the same. The sweep takes bytes that none names.
			f.key = ""
			return false, err
		}
		if row.Fields["storage_key"] == f.key {
			f.key = ""
		}
	}
	if len(refused) == 0 {
		return partial, nil
	}
	if !there {
		// The note was written with links to them.
		if err := write(syncer.Update, map[string]any{"body": written(refused)}); err != nil {
			return true, err
		}
	}
	return true, nil
}

// without is blocks without the pictures at an address.
func without(nodes []*ydoc.Node, src string) []*ydoc.Node {
	var out []*ydoc.Node
	for _, n := range nodes {
		if n.Type == "image" && n.Attrs["src"] == src {
			continue
		}
		if len(n.Content) > 0 {
			with := *n
			with.Content = without(n.Content, src)
			n = &with
		}
		out = append(out, n)
	}
	return out
}

func cutFold(s, prefix string) (string, bool) {
	if len(s) < len(prefix) || !strings.EqualFold(s[:len(prefix)], prefix) {
		return s, false
	}
	return s[len(prefix):], true
}

// pictureIn is a picture written into an address itself, as some mail programs put them.
func pictureIn(src string) (Attachment, bool) {
	rest, ok := cutFold(src, "data:image/")
	if !ok {
		return Attachment{}, false
	}
	_, data, ok := strings.Cut(rest, ";base64,")
	if !ok {
		return Attachment{}, false
	}
	raw, err := base64.StdEncoding.DecodeString(strings.Join(strings.Fields(data), ""))
	seen := http.DetectContentType(raw)
	if err != nil || !pictureTypes[seen] {
		return Attachment{}, false
	}
	return Attachment{Name: "picture." + strings.TrimPrefix(seen, "image/"), Data: raw}, true
}

func (s *Service) record(ctx context.Context, addr sqlitedb.InboundAddress, m *Message, outcome, note string, partial bool) error {
	cut := func(text string, n int) string {
		text = strings.Join(strings.Fields(plainly(text)), " ")
		if utf8.RuneCountInString(text) > n {
			return string([]rune(text)[:n])
		}
		return text
	}
	return s.st.InsertInboundMail(ctx, sqlitedb.InsertInboundMailParams{
		ID: uuid.NewString(), UserID: addr.UserID, NoteID: sql.NullString{String: note, Valid: note != ""},
		FromAddress: cut(m.From, maxFromShown), Subject: cut(m.Subject, maxSubject), Outcome: outcome, Size: m.Size, Partial: partial, Now: s.now(),
	})
}

// Prune forgets mail older than the list shows.
func (s *Service) Prune(ctx context.Context) error {
	return s.st.PurgeInboundMail(ctx, s.now().Add(-keepMail))
}
