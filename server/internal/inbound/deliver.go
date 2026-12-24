package inbound

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/base64"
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
)

// Service makes notes of mail.
type Service struct {
	st      *store.Store
	log     *slog.Logger
	sync    *syncer.Service
	files   *files.Store
	pattern *regexp.Regexp
	now     func() time.Time
}

// AddressPattern finds a person's token in a header, from the address the server's
// settings say theirs look like.
func AddressPattern(template string) *regexp.Regexp {
	before, after, _ := strings.Cut(template, "{token}")
	return regexp.MustCompile(`(?i)(?:^|[<\s,;:"'(])` + regexp.QuoteMeta(before) + `([a-z2-7]{26})` + regexp.QuoteMeta(after) + `(?:$|[>\s,;"')])`)
}

// New makes the service, for addresses that look like template.
func New(st *store.Store, log *slog.Logger, sync *syncer.Service, fs *files.Store, template string) *Service {
	return &Service{st: st, log: log, sync: sync, files: fs, pattern: AddressPattern(template), now: store.Now}
}

// screened is someone's address that takes a message, to be read in full now.
type screened struct {
	addr sqlitedb.InboundAddress
	user store.User
	// notebook is their own, whose Unfiled the note goes in.
	notebook string
	note     string
}

// Screen decides about a message from its headers alone, so that mail from a stranger
// never costs more than reading those. It returns whom it is taken for, and whether it
// named an address at all. An error means trying again later may help.
func (s *Service) Screen(ctx context.Context, m *Message) (ok []screened, named bool, err error) {
	for _, token := range m.RecipientsMatching(s.pattern) {
		named = true
		to, err := s.screenFor(ctx, token, m)
		if err != nil {
			return nil, true, err
		}
		if to != nil {
			ok = append(ok, *to)
		}
	}
	return ok, named, nil
}

func (s *Service) screenFor(ctx context.Context, token string, m *Message) (*screened, error) {
	addr, err := s.st.GetInboundAddressByHash(ctx, accounts.InboundTokenHash(token))
	if errors.Is(err, sql.ErrNoRows) {
		// An address turned off and one that never was are the same to a sender.
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	user, err := s.st.GetUser(ctx, addr.UserID)
	if err != nil || user.DeletedAt.Valid {
		return nil, err
	}
	notebook, err := s.st.PersonalNotebookOf(ctx, addr.UserID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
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
	if why != "" {
		return nil, s.refuse(ctx, addr, m, why)
	}
	// The same message always makes the same note, so one delivered again finds it was
	// made, even if it is gone since. One cut short has no line in the list, and is
	// finished now.
	to := &screened{addr: addr, user: user, notebook: notebook, note: noteID(addr.UserID, m)}
	n, err := s.st.CountInboundMailOfNote(ctx, sqlitedb.CountInboundMailOfNoteParams{UserID: addr.UserID, NoteID: sql.NullString{String: to.note, Valid: true}})
	if err != nil || n > 0 {
		return nil, err
	}
	day, err := s.lately(ctx, addr)
	if err != nil {
		return nil, err
	}
	if day.Made >= maxPerDay || day.Bytes+m.Size > maxBytesPerDay {
		return nil, s.refuse(ctx, addr, m, RefusedLimit)
	}
	return to, nil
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
	return s.record(ctx, addr, m, outcome, "")
}

// accept makes the note of a message that passed Screen, read in full now.
func (s *Service) accept(ctx context.Context, to screened, m *Message) error {
	if err := s.makeNote(ctx, to, m); err != nil {
		if ctx.Err() != nil || apperr.KindOf(err) == 0 {
			return err
		}
		// Refused by the rules for notes, which trying again will not change.
		s.log.Warn("email to notes: a note was refused", "err", err)
		return s.record(ctx, to.addr, m, Failed, "")
	}
	// Written last, so that a delivery cut short before it is finished the next time.
	return s.record(ctx, to.addr, m, Made, to.note)
}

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

// noteID is a message's note, the same for the same message to the same person.
func noteID(userID string, m *Message) string {
	key := m.MessageID
	if key == "" {
		key = m.From + "\x00" + m.Subject + "\x00" + m.Date.UTC().Format(time.RFC3339)
	}
	return uuid.NewSHA1(uuid.NameSpaceOID, []byte("emailed\x00"+userID+"\x00"+key)).String()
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

// makeNote makes a message's note and its files. Every step can be done again, so a
// delivery cut short can be finished by running it once more.
func (s *Service) makeNote(ctx context.Context, to screened, m *Message) error {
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
			name: files.CleanName(plainly(a.Name)), mime: typeOf(a), key: key, size: size,
		}
		kept = append(kept, f)
		return f, nil
	}
	var left []string
	named := map[string]*file{}
	for _, a := range m.Attachments {
		if a.Size > 0 {
			left = append(left, fmt.Sprintf("Not kept, larger than %d MB: %s (%d MB)", maxFile>>20, files.CleanName(plainly(a.Name)), a.Size>>20))
			continue
		}
		f, err := keep(a)
		if err != nil {
			return err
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
		return failed
	}
	if len(body) == 0 {
		body = readPlain(m.Text)
	}
	body, all := (&room{nodes: maxNodes, chars: maxChars}).cut(body)
	if !all {
		left = append(left, "The rest of this email was too long to keep here.")
	}
	if r.away == 1 {
		left = append(left, "Not fetched, as it is on the web and not in the email: 1 picture")
	} else if r.away > 1 {
		left = append(left, fmt.Sprintf("Not fetched, as they are on the web and not in the email: %d pictures", r.away))
	}
	if !strings.EqualFold(m.From, to.user.Email) {
		body = slices.Insert(body, 0, para(text("Emailed by "+plainly(m.From))))
	}
	for _, f := range kept {
		switch {
		case f.shown:
		case f.isPicture():
			body = append(body, para(&ydoc.Node{Type: "image", Attrs: map[string]any{"src": address(f), "alt": f.name}}))
		case strings.HasPrefix(f.mime, "audio/"):
			// What makes a link a player (web/src/lib/docs/audioLine.ts).
			body = append(body, para(link(f.name, address(f), "Audio")))
		default:
			body = append(body, para(link(f.name, address(f), "")))
		}
	}
	for _, line := range left {
		body = append(body, para(text(line)))
	}

	fields := map[string]json.RawMessage{}
	for k, v := range map[string]any{"title": titleOf(m), "body": ydoc.Markdown(ydoc.Doc(body...)), "unfiled_by": to.user.ID, "subnotebook_id": nil} {
		raw, err := json.Marshal(v)
		if err != nil {
			return err
		}
		fields[k] = raw
	}
	_, _, err := s.sync.Write(ctx, to.user.ID, to.notebook, syncer.Write{Entity: "note", ID: to.note, Mode: syncer.Create, Fields: fields})
	// There already, from a delivery that was cut short.
	if err != nil && apperr.KindOf(err) != apperr.Conflict {
		return err
	}
	for _, f := range kept {
		row, err := s.sync.CreateAttachment(ctx, to.user.ID, to.notebook, syncer.NewAttachment{
			ID: f.id, NoteID: to.note, Filename: f.name, Mime: f.mime, StorageKey: f.key, Size: f.size,
		})
		if err != nil && apperr.KindOf(err) != 0 {
			s.log.Warn("email to notes: a file was refused", "err", err)
			continue
		}
		if err != nil {
			// Its row may be there all the same. The sweep takes bytes that none names.
			f.key = ""
			return err
		}
		if row.Fields["storage_key"] == f.key {
			f.key = ""
		}
	}
	return nil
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

func (s *Service) record(ctx context.Context, addr sqlitedb.InboundAddress, m *Message, outcome, note string) error {
	cut := func(text string, n int) string {
		text = strings.Join(strings.Fields(plainly(text)), " ")
		if utf8.RuneCountInString(text) > n {
			return string([]rune(text)[:n])
		}
		return text
	}
	return s.st.InsertInboundMail(ctx, sqlitedb.InsertInboundMailParams{
		ID: uuid.NewString(), UserID: addr.UserID, NoteID: sql.NullString{String: note, Valid: note != ""},
		FromAddress: cut(m.From, maxFromShown), Subject: cut(m.Subject, maxSubject), Outcome: outcome, Size: m.Size, Now: s.now(),
	})
}

// Prune forgets mail older than the list shows.
func (s *Service) Prune(ctx context.Context) error {
	return s.st.PurgeInboundMail(ctx, s.now().Add(-keepMail))
}
