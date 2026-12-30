// Package notify tells people what happened: it turns changes (a mention,
// a comment, an accepted invite) into notifications for the people
// concerned, keeps the in-app list, and queues email as each person's
// preferences say. Nobody is told about their own actions, or about a note
// they cannot see.
package notify

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"html"
	"log/slog"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/jobs"
	"github.com/locodarwin/preston/server/internal/mail"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// Job kinds this package handles.
const (
	jobChange      = "notify.change"      // a synced change that may notify people
	jobEmail       = "notify.email"       // email one notification
	jobSubnotebook = "notify.subnotebook" // a subnotebook that went to someone else
	jobMail        = "notify.mail"        // send a prepared message (security email, a failed backup)
)

// Content is what notifications need from sync.
type Content interface {
	Thread(ctx context.Context, threadID string) (syncer.ThreadBrief, bool, error)
	Note(ctx context.Context, noteID string) (syncer.NoteBrief, bool, error)
	ThreadPeople(ctx context.Context, threadID string) ([]string, error)
	Sees(ctx context.Context, userID, notebookID, entity, id string) (bool, error)
	File(ctx context.Context, fileID string) (syncer.FileBrief, bool, error)
	CheckoutsDue(ctx context.Context, before time.Time, limit int) ([]syncer.FileBrief, error)
}

// Poker tells a user's open apps that they have something new.
type Poker interface {
	Notify(userIDs ...string)
}

// Config is what the service needs from the server's settings.
type Config struct {
	BaseURL string // public URL, for links in emails
	// Email is true when email is set up; otherwise messages go to the
	// server log, which settings tell people.
	Email bool
}

// Service creates and delivers notifications.
type Service struct {
	st      *store.Store
	log     *slog.Logger
	jobs    *jobs.Runner
	mail    mail.Sender
	content Content
	poker   Poker
	baseURL string
	email   bool
}

// mailWorkers is how many emails of each kind go out at once.
const mailWorkers = 2

// New builds the service and registers its jobs with the runner.
func New(st *store.Store, log *slog.Logger, runner *jobs.Runner, sender mail.Sender, content Content, poker Poker, cfg Config) *Service {
	s := &Service{st: st, log: log, jobs: runner, mail: sender, content: content, poker: poker,
		baseURL: strings.TrimSuffix(cfg.BaseURL, "/"), email: cfg.Email}
	runner.Handle(jobChange, s.handleChange)
	runner.Handle(jobSubnotebook, s.handleSubnotebook)
	// Mail waits on the mail server, which may not answer for a while;
	// in a lane of its own it holds up nothing else.
	runner.HandleConcurrent(jobEmail, mailWorkers, s.handleEmail)
	runner.HandleConcurrent(jobMail, mailWorkers, s.handleMail)
	runner.Every("checkouts", checkoutPoll, s.RemindCheckouts)
	return s
}

// QueueMail queues a prepared email, which the mail lane sends with
// retries: messages from elsewhere in the server, such as a failed
// backup's.
func QueueMail(ctx context.Context, q store.Queries, m mail.Message, now time.Time) error {
	return jobs.Enqueue(ctx, q, jobMail, m, now, now)
}

// CanEmail reports whether email is set up on this instance.
func (s *Service) CanEmail() bool { return s.email }

func (s *Service) now() time.Time { return s.jobs.Now() }

// poke tells users' open apps to reload their notifications, so a read
// on one device clears the count on the others too.
func (s *Service) poke(userIDs ...string) {
	if len(userIDs) > 0 && s.poker != nil {
		s.poker.Notify(userIDs...)
	}
}

// Path is the address of a notebook in the app, without the host: it opens
// the notebook.
func Path(notebookID string) string {
	return "/?" + url.Values{"ws": {notebookID}}.Encode()
}

// ThreadPath is where a thread on a note opens in the app: in the note's
// subnotebook, or in Unfiled.
func ThreadPath(t syncer.ThreadBrief, notebookID string) string {
	q := url.Values{}
	q.Set("note", t.NoteID)
	q.Set("thread", t.ID)
	q.Set("ws", notebookID)
	if t.SubnotebookID == "" {
		return "/unfiled?" + q.Encode()
	}
	return "/subnotebooks/" + url.PathEscape(t.SubnotebookID) + "?" + q.Encode()
}

// noticePath is where a notification leads when opened from outside the app
// (an email): the thread or the file it is about, or else its notebook. The
// app marks the notification read as it opens.
func (s *Service) noticePath(ctx context.Context, n sqlitedb.Notification) (string, error) {
	path, err := s.about(ctx, n.NotebookID, n.FileID, n.NoteThreadID)
	return path + "&n=" + url.QueryEscape(n.ID), err
}

// about is where a notification about a file or a thread leads, or else its
// notebook's address.
func (s *Service) about(ctx context.Context, notebookID string, fileID, threadID sql.NullString) (string, error) {
	if fileID.Valid {
		f, ok, err := s.content.File(ctx, fileID.String)
		if err != nil {
			return "", err
		}
		if ok {
			return FilePath(f), nil
		}
	}
	if threadID.Valid {
		t, ok, err := s.content.Thread(ctx, threadID.String)
		if err != nil {
			return "", err
		}
		if ok {
			return ThreadPath(t, notebookID), nil
		}
	}
	return Path(notebookID), nil
}

// noticeLink is noticePath with the host.
func (s *Service) noticeLink(ctx context.Context, n sqlitedb.Notification) (string, error) {
	path, err := s.noticePath(ctx, n)
	return s.baseURL + path, err
}

// Notice is a notification to create.
type Notice struct {
	UserID     string
	NotebookID string
	Kind       Kind
	Thread     *syncer.ThreadBrief // nil when not about a thread on a note
	ActorID    string
	Title      string
	Body       string
}

// planned is a notification checked and ready to insert.
type planned struct {
	Notice
	channels Channels
}

// plan decides whether and where a notification goes: never to the actor,
// never to someone who cannot see its note, and only on the channels the
// person chose, for its kind and its notebook.
func (s *Service) plan(ctx context.Context, n Notice) (*planned, error) {
	if n.UserID == "" || n.UserID == n.ActorID {
		return nil, nil
	}
	if n.Thread != nil {
		if sees, err := s.seesThread(ctx, n.UserID, n.NotebookID, *n.Thread); err != nil || !sees {
			return nil, err
		}
	} else if sees, err := s.sees(ctx, n.UserID, n.NotebookID); err != nil || !sees {
		return nil, err
	}
	prefs, _, err := s.Prefs(ctx, n.UserID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	c := prefs.Channels(n.NotebookID, n.Kind)
	if !c.App && !c.Email {
		return nil, nil
	}
	return &planned{Notice: n, channels: c}, nil
}

// sees reports whether a user may hear from a notebook right now: they are
// still in it.
func (s *Service) sees(ctx context.Context, userID, notebookID string) (bool, error) {
	_, err := s.st.GetMembership(ctx, sqlitedb.GetMembershipParams{NotebookID: notebookID, UserID: userID})
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}

// seesThread is sees for a thread on a note: it is not in the trash, nor its
// note, and the person can see the note.
func (s *Service) seesThread(ctx context.Context, userID, notebookID string, t syncer.ThreadBrief) (bool, error) {
	if t.Deleted {
		return false, nil
	}
	return s.content.Sees(ctx, userID, notebookID, "note_thread", t.ID)
}

// stillSees is sees for a notification about to be delivered, with what it is
// about as it is now: access lost since it was made stops the delivery.
func (s *Service) stillSees(ctx context.Context, n sqlitedb.Notification) (bool, error) {
	if n.NoteThreadID.Valid {
		t, ok, err := s.content.Thread(ctx, n.NoteThreadID.String)
		if err != nil || !ok {
			return false, err
		}
		return s.seesThread(ctx, n.UserID, n.NotebookID, t)
	}
	return s.sees(ctx, n.UserID, n.NotebookID)
}

// insert writes a planned notification and queues its deliveries, inside
// the caller's transaction.
func (s *Service) insert(ctx context.Context, q store.Queries, p *planned) error {
	now := s.now()
	id := uuid.Must(uuid.NewV7()).String()
	params := sqlitedb.InsertNotificationParams{
		ID: id, UserID: p.UserID, NotebookID: p.NotebookID, Kind: string(p.Kind),
		Title: p.Title, Body: p.Body, InApp: p.channels.App, Now: now,
	}
	if p.Thread != nil {
		params.NoteThreadID = sql.NullString{String: p.Thread.ID, Valid: true}
	}
	if p.ActorID != "" {
		params.ActorID = sql.NullString{String: p.ActorID, Valid: true}
	}
	if err := q.InsertNotification(ctx, params); err != nil {
		return err
	}
	if p.channels.Email {
		return jobs.Enqueue(ctx, q, jobEmail, ref{ID: id}, now, now)
	}
	return nil
}

// Send creates notifications, skipping anyone who should not get them, in
// one transaction, then tells the open apps and the runner.
func (s *Service) Send(ctx context.Context, list ...Notice) error {
	var ready []*planned
	for _, n := range list {
		p, err := s.plan(ctx, n)
		if err != nil {
			return err
		}
		if p != nil {
			ready = append(ready, p)
		}
	}
	if len(ready) == 0 {
		return nil
	}
	err := s.st.InTx(ctx, func(q store.Queries) error {
		for _, p := range ready {
			if err := s.insert(ctx, q, p); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	var poke []string
	for _, p := range ready {
		if p.channels.App {
			poke = append(poke, p.UserID)
		}
	}
	s.poke(poke...)
	s.jobs.Wake()
	return nil
}

// change is the payload of a notify.change job: one synced change that
// may concern people.
type change struct {
	Kind       string `json:"kind"` // comment, comment_edited, released or removed
	NotebookID string `json:"notebookId"`
	ActorID    string `json:"actorId"`
	ThreadID   string `json:"threadId,omitempty"`  // comments: the thread they are in
	FileID     string `json:"fileId,omitempty"`    // released: the file
	UserID     string `json:"userId,omitempty"`    // released: who held it
	Body       string `json:"body,omitempty"`      // comments: the text
	Previous   string `json:"previous,omitempty"`  // edits: the text before
	RemovedID  string `json:"removedId,omitempty"` // removed: the note, or what it was in
	// Along are the notes that moved with it.
	Along []string `json:"along,omitempty"`
}

// The kinds of change. kindRemoved says a note, or the subnotebook it is in, was
// removed or restored, or that a note moved to where others see it: it reaches
// no one's list, only their open apps.
const (
	kindComment  = "comment"
	kindEdited   = "comment_edited"
	kindReleased = "released"
	kindRemoved  = "removed"
)

// Applied queues work for an accepted op that may concern people. It runs
// inside the op's transaction and only writes a job, so delivering never
// slows or fails a push.
func (s *Service) Applied(ctx context.Context, q store.Queries, a syncer.Applied) error {
	str := func(m map[string]any, k string) string { v, _ := m[k].(string); return v }
	c := change{NotebookID: a.NotebookID, ActorID: a.ActorID}
	switch a.Entity {
	case "subnotebook", "note":
		// Removed, restored or moved: what people's lists show about it has
		// changed.
		removed := slices.Contains(a.Accepted, "deleted_at") && (a.Before["deleted_at"] == nil) != (a.Values["deleted_at"] == nil)
		moved := slices.Contains(a.Accepted, "subnotebook_id") || slices.Contains(a.Accepted, "unfiled_by")
		if a.Created || !removed && !moved {
			return nil
		}
		c.Kind, c.RemovedID, c.Along = kindRemoved, a.ID, a.Along
	case "file":
		// Someone else's check-out released: its holder hears of it.
		holder := str(a.Before, "checked_out_by")
		if !slices.Contains(a.Accepted, "checked_out_by") || holder == "" || holder == a.ActorID || a.Values["checked_out_by"] != nil {
			return nil
		}
		c.Kind, c.FileID, c.UserID = kindReleased, a.ID, holder
	case "note_comment":
		// What is written in someone's Unfiled is for nobody else, though the
		// note is filed a moment later.
		if a.Values["deleted_at"] != nil || a.Unfiled {
			return nil
		}
		c.Body, c.ThreadID = str(a.Values, "body"), str(a.Values, "thread_id")
		switch {
		case a.Created:
			c.Kind = kindComment
		case slices.Contains(a.Accepted, "body"):
			c.Kind, c.Previous = kindEdited, str(a.Before, "body")
			if len(newMentions(c.Body, c.Previous)) == 0 {
				return nil
			}
		default:
			return nil
		}
	default:
		return nil
	}
	now := s.now()
	return jobs.Enqueue(ctx, q, jobChange, c, now, now)
}

// Committed runs the queued work promptly.
func (s *Service) Committed() { s.jobs.Wake() }

func (s *Service) handleChange(ctx context.Context, payload []byte) error {
	var c change
	if err := json.Unmarshal(payload, &c); err != nil {
		return err
	}
	switch c.Kind {
	case kindRemoved:
		var told []string
		for _, id := range append([]string{c.RemovedID}, c.Along...) {
			users, err := s.st.ListUsersNotifiedAbout(ctx, id)
			if err != nil {
				return err
			}
			told = append(told, users...)
		}
		slices.Sort(told)
		s.poke(slices.Compact(told)...)
		return nil
	case kindReleased:
		return s.released(ctx, c)
	case kindComment, kindEdited:
		return s.threadChanged(ctx, c)
	}
	return nil
}

// threadChanged tells those mentioned in a comment on a note and, for a
// new comment, those already in its thread. plan keeps out anyone who cannot
// see the note.
func (s *Service) threadChanged(ctx context.Context, c change) error {
	thread, ok, err := s.content.Thread(ctx, c.ThreadID)
	if err != nil || !ok || thread.Deleted {
		return err
	}
	actor := s.nameOf(ctx, c.ActorID)
	base := Notice{NotebookID: c.NotebookID, Thread: &thread, ActorID: c.ActorID}
	mentioned := newMentions(c.Body, c.Previous)
	excerpt := s.excerpts(ctx, c.NotebookID, c.Body)
	var out []Notice
	for _, id := range mentioned {
		// Anyone can be named. plan asks this too, but what they would read is made before that.
		if sees, err := s.seesThread(ctx, id, c.NotebookID, thread); err != nil {
			return err
		} else if !sees {
			continue
		}
		n := base
		n.UserID, n.Kind, n.Title, n.Body = id, Mention, actor+" mentioned you in "+thread.NoteTitle, excerpt(id)
		out = append(out, n)
	}
	if c.Kind == kindComment {
		people, err := s.content.ThreadPeople(ctx, thread.ID)
		if err != nil {
			return err
		}
		for _, id := range people {
			if slices.Contains(mentioned, id) {
				continue
			}
			n := base
			n.UserID, n.Kind, n.Title, n.Body = id, NoteComment, actor+" commented on "+thread.NoteTitle, excerpt(id)
			out = append(out, n)
		}
	}
	return s.Send(ctx, out...)
}

func (s *Service) nameOf(ctx context.Context, userID string) string {
	if u, err := s.st.GetUser(ctx, userID); err == nil {
		return u.Name
	}
	return "Someone"
}

// InviteAccepted tells whoever sent an invitation that it was accepted.
// It runs after the accept has committed; a failure is only logged.
// To one of a subnotebook, it names the subnotebook: whoever sent it may not know what the
// notebook is called.
func (s *Service) InviteAccepted(ctx context.Context, notebookID, subnotebookID, inviterID, userID string) {
	u, err := s.st.GetUser(ctx, userID)
	if err != nil {
		s.log.Warn("notify: invite accepted", "err", err)
		return
	}
	ws, err := s.st.GetNotebook(ctx, notebookID)
	if err != nil {
		s.log.Warn("notify: invite accepted", "err", err)
		return
	}
	joined := ws.Name
	if subnotebookID != "" {
		p, err := s.st.GetSubnotebook(ctx, subnotebookID)
		if err != nil {
			s.log.Warn("notify: invite accepted", "err", err)
			return
		}
		joined = p.Name
	}
	err = s.Send(ctx, Notice{
		UserID: inviterID, NotebookID: notebookID, Kind: InviteAccepted, ActorID: userID,
		Title: u.Name + " joined " + joined,
		Body:  u.Name + " (" + u.Email + ") accepted your invitation.",
	})
	if err != nil {
		s.log.Warn("notify: invite accepted", "err", err)
	}
}

// mentionPattern is how a comment stores a mention: @[Name](user:<id>).
var mentionPattern = regexp.MustCompile(`@\[([^\]\n]{1,100})\]\(user:([A-Za-z0-9-]{1,64})\)`)

// referencePattern is how a comment stores a note it refers to: a Markdown
// link to an address in the app (web/src/lib/docs/comments.ts), its words in
// group 1 and the address in group 2. A comment stores only "note" for words.
var referencePattern = regexp.MustCompile(`\[([^\]\n]{1,200})\]\((/[^)\s]*)\)`)

// Mentions lists the users a text mentions, each once, in order. A comment
// is Markdown, where a mention written inside code is words and tells nobody
// (MarkdownMentions).
func Mentions(body string) []string {
	var ids []string
	for _, m := range mentionPattern.FindAllStringSubmatch(body, -1) {
		if !slices.Contains(ids, m[2]) {
			ids = append(ids, m[2])
		}
	}
	return ids
}

// MarkdownMentions lists the users a comment mentions, each once, in order, leaving out its code blocks and code spans,
// which show what is written in them as it is.
func MarkdownMentions(body string) []string {
	return Mentions(withoutCode(body))
}

// newMentions are the users a comment mentions that previous did not.
func newMentions(body, previous string) []string {
	before := MarkdownMentions(previous)
	var out []string
	for _, id := range MarkdownMentions(body) {
		if !slices.Contains(before, id) {
			out = append(out, id)
		}
	}
	return out
}

// codeFence is a line that opens or closes a code block: its quote marks,
// the fence, and what follows it.
var codeFence = regexp.MustCompile("^(?:[ \t]*>)*[ \t]*(`{3,}|~{3,})(.*)$")

// withoutCode is a comment's Markdown with its fenced code blocks taken out,
// as CommonMark closes them (the same mark, at least as long, nothing after
// it), and its code spans (a run of backticks to the next run as long).
func withoutCode(body string) string {
	lines := strings.Split(body, "\n")
	kept := make([]string, 0, len(lines))
	open := ""
	for _, line := range lines {
		m := codeFence.FindStringSubmatch(line)
		if open != "" {
			if m != nil && m[1][0] == open[0] && len(m[1]) >= len(open) && strings.TrimSpace(m[2]) == "" {
				open = ""
			}
			kept = append(kept, "")
			continue
		}
		if m != nil && (m[1][0] != '`' || !strings.Contains(m[2], "`")) {
			open = m[1]
			kept = append(kept, "")
			continue
		}
		kept = append(kept, line)
	}
	text := strings.Join(kept, "\n")
	var b strings.Builder
	for i := 0; i < len(text); {
		if text[i] != '`' {
			b.WriteByte(text[i])
			i++
			continue
		}
		n := 0
		for i+n < len(text) && text[i+n] == '`' {
			n++
		}
		// An escaped backtick, or a run with no run as long to close it, is words.
		if i > 0 && text[i-1] == '\\' {
			b.WriteString(text[i : i+n])
			i += n
			continue
		}
		end := closingRun(text, i+n, n)
		if end < 0 {
			b.WriteString(text[i : i+n])
			i += n
			continue
		}
		b.WriteByte(' ')
		i = end + n
	}
	return b.String()
}

// closingRun is where the next run of exactly n backticks from i starts, or -1.
func closingRun(text string, i, n int) int {
	for i < len(text) {
		if text[i] != '`' {
			i++
			continue
		}
		j := i
		for j < len(text) && text[j] == '`' {
			j++
		}
		if j-i == n {
			return i
		}
		i = j
	}
	return -1
}

// Excerpt is a comment as one short line of plain words, for a notification
// or its email: mentions as @Name, a reference to a note as "a note" (the title only goes to those who may see it, Service.excerpts)
// and a link as its words and address, the Markdown's marks left out (see
// plainComment), white space collapsed, cut at max characters.
func Excerpt(body string, max int) string {
	return excerpt(body, max, nil)
}

// excerpt is Excerpt with the words for each reference from title, given its
// address; nil gives "a note".
func excerpt(body string, max int, title func(href string) string) string {
	text := strings.Join(strings.Fields(plainComment(body, title)), " ")
	if utf8.RuneCountInString(text) <= max {
		return text
	}
	r := []rune(text)
	return strings.TrimSpace(string(r[:max-1])) + "…"
}

// What plainComment takes out of a comment's Markdown (web/src/lib/docs/comments.ts).
// An image takes the marker after it that gives its size (ydoc's imageMarker).
var (
	fencePattern     = regexp.MustCompile("^\\s*(?:>\\s?)*(```|~~~)")
	quotePattern     = regexp.MustCompile(`^\s*(?:>\s?)+`)
	headingPattern   = regexp.MustCompile(`^\s{0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$`)
	boxPattern       = regexp.MustCompile(`^(\s*)[-*+]\s+\[([ xX])\]\s+`)
	bulletPattern    = regexp.MustCompile(`^(\s*)[-*+]\s+`)
	rulePattern      = regexp.MustCompile(`^\s*(?:[-*_]\s*){3,}$`)
	linkPattern      = regexp.MustCompile(`\[([^\]\n]{1,500})\]\(((?:https?|mailto):[^)\s]+)\)`)
	imagePattern     = regexp.MustCompile(`!\[([^\]\n]{0,500})\]\(([^)\s]+)\)(?:<!-- preston:image (?:100|[1-9][0-9]|auto)(?: (?:left|center|right))?(?: "[^"<>\n]*")? -->)?`)
	codeSpanPattern  = regexp.MustCompile("`([^`\n]+)`")
	strongPattern    = regexp.MustCompile(`\*\*([^*\n]+?)\*\*|__([^_\n]+?)__|~~([^~\n]+?)~~`)
	emPattern        = regexp.MustCompile(`(^|[^\w*])\*([^*\s](?:[^*\n]*?[^*\s])?)\*`)
	underPattern     = regexp.MustCompile(`(^|[^\w_])_([^_\s](?:[^_\n]*?[^_\s])?)_($|[^\w_])`)
	escapedPattern   = regexp.MustCompile("\\\\([\\\\`*_{}\\[\\]()#+\\-.!>~|<&])")
	hardBreakPattern = regexp.MustCompile(`\\$`)
)

// plainComment is a comment's Markdown as words to read in a notification:
// what the comment box writes (headings, lists, checklists, quotes, code
// blocks, bold, italic, struck and code words, links, images, escapes and
// entities) without the marks that show it, a checklist's boxes as ☐ and ☑,
// a bullet as • and an image as (image: its words). Line breaks stay;
// Excerpt collapses them.
func plainComment(body string, title func(href string) string) string {
	lines := strings.Split(strings.ReplaceAll(body, "\r\n", "\n"), "\n")
	out := make([]string, 0, len(lines))
	fence := ""
	for _, line := range lines {
		if m := fencePattern.FindStringSubmatch(line); m != nil {
			switch fence {
			case "":
				fence = m[1]
			case m[1]:
				fence = ""
			}
			continue
		}
		if fence != "" {
			out = append(out, quotePattern.ReplaceAllString(line, ""))
			continue
		}
		line = quotePattern.ReplaceAllString(line, "")
		if rulePattern.MatchString(line) {
			continue
		}
		if m := headingPattern.FindStringSubmatch(line); m != nil {
			line = m[1]
		}
		if m := boxPattern.FindStringSubmatch(line); m != nil {
			box := "☐ "
			if m[2] != " " {
				box = "☑ "
			}
			line = m[1] + box + line[len(m[0]):]
		} else {
			line = bulletPattern.ReplaceAllString(line, "$1• ")
		}
		line = hardBreakPattern.ReplaceAllString(line, "")
		line = mentionPattern.ReplaceAllString(line, "@$1")
		// An image is said to be one, with its words.
		line = imagePattern.ReplaceAllStringFunc(line, func(s string) string {
			if words := strings.TrimSpace(unescape(imagePattern.FindStringSubmatch(s)[1])); words != "" {
				return "(image: " + words + ")"
			}
			return "(image)"
		})
		line = referencePattern.ReplaceAllStringFunc(line, func(s string) string {
			m := referencePattern.FindStringSubmatch(s)
			switch {
			case syncer.LinkTarget(m[2]) == "":
				return m[1] // a path of the app that is no note: its words
			case title != nil:
				return title(m[2])
			default:
				return "a note"
			}
		})
		line = linkPattern.ReplaceAllStringFunc(line, func(s string) string {
			m := linkPattern.FindStringSubmatch(s)
			words, address := unescape(m[1]), m[2]
			if words == address || words == strings.TrimPrefix(strings.TrimPrefix(address, "mailto:"), "http://") {
				return address
			}
			return words + " (" + address + ")"
		})
		line = codeSpanPattern.ReplaceAllString(line, "$1")
		line = strongPattern.ReplaceAllString(line, "$1$2$3")
		line = emPattern.ReplaceAllString(line, "$1$2")
		line = underPattern.ReplaceAllString(line, "$1$2$3")
		out = append(out, unescape(line))
	}
	return strings.Join(out, "\n")
}

// maxLooked is how many different notes an excerpt names by their titles.
const maxLooked = 50

// excerpts gives a comment's excerpt for each person told: a note it refers to
// shows what it is called now to those who may see it, and as "a note" to
// anyone else, as the app shows it. Each is looked up once.
func (s *Service) excerpts(ctx context.Context, notebookID, body string) func(userID string) string {
	type target struct {
		title, id string
		ok        bool
	}
	found := map[string]target{}
	look := func(href string) target {
		if t, seen := found[href]; seen {
			return t
		}
		var t target
		id := syncer.LinkTarget(href)
		if p, ok, err := s.content.Note(ctx, id); err == nil && ok && !p.Deleted && p.NotebookID == notebookID {
			t = target{p.Title, id, true}
		}
		found[href] = t
		return t
	}
	return func(userID string) string {
		shown := map[string]string{}
		return excerpt(body, 200, func(href string) string {
			if title, asked := shown[href]; asked {
				return title
			}
			title := "a note"
			// Each takes at least a letter of the few that are shown.
			if len(shown) >= maxLooked {
				return title
			}
			if t := look(href); t.ok {
				if sees, err := s.content.Sees(ctx, userID, notebookID, "note", t.id); err == nil && sees {
					title = t.title
				}
			}
			shown[href] = title
			return title
		})
	}
}

// unescape takes out Markdown's backslashes and HTML's entities.
func unescape(s string) string {
	return html.UnescapeString(escapedPattern.ReplaceAllString(s, "$1"))
}

// Item is a notification as its user sees it in the app.
type Item struct {
	sqlitedb.ListNotificationsRow
	URL string
}

// Page is a page of the in-app list.
type Page struct {
	Items  []Item
	Unread int64
	// Next is the cursor for the following note, "" at the end.
	Next string
}

// List returns a user's notifications, newest first, after the cursor
// before ("" for the first page).
func (s *Service) List(ctx context.Context, userID, before string, limit int) (Page, error) {
	if limit < 1 || limit > 100 {
		limit = 30
	}
	params := sqlitedb.ListNotificationsParams{
		UserID: userID, BeforeAt: time.Date(9999, 1, 1, 0, 0, 0, 0, time.UTC), MaxRows: int64(limit + 1),
	}
	if before != "" {
		n, err := s.st.GetNotification(ctx, before)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && n.UserID != userID) {
			return Page{}, apperr.New(apperr.Invalid, "That page of notifications does not exist.")
		}
		if err != nil {
			return Page{}, err
		}
		params.BeforeAt, params.BeforeID = n.CreatedAt, n.ID
	}
	may := map[about]bool{}
	readable := func(a about) (bool, error) {
		if ok, asked := may[a]; asked {
			return ok, nil
		}
		ok, err := s.listable(ctx, userID, a)
		if err == nil {
			may[a] = ok
		}
		return ok, err
	}
	p := Page{Items: []Item{}}
	unread, err := s.st.CountUnreadNotifications(ctx, userID)
	if err != nil {
		return Page{}, err
	}
	for _, u := range unread {
		ok, err := readable(about{u.NotebookID, u.NoteThreadID.String, u.FileID.String})
		if err != nil {
			return Page{}, err
		}
		if ok {
			p.Unread += u.Unread
		}
	}
	// Those they may not read are passed over without a gap in the note.
	for {
		rows, err := s.st.ListNotifications(ctx, params)
		if err != nil {
			return Page{}, err
		}
		for _, r := range rows {
			ok, err := readable(about{r.NotebookID, r.NoteThreadID.String, r.FileID.String})
			if err != nil {
				return Page{}, err
			}
			if !ok {
				continue
			}
			if len(p.Items) == limit {
				p.Next = p.Items[limit-1].ID
				return p, nil
			}
			path, err := s.about(ctx, r.NotebookID, r.FileID, r.NoteThreadID)
			if err != nil {
				return Page{}, err
			}
			p.Items = append(p.Items, Item{ListNotificationsRow: r, URL: path})
		}
		if int64(len(rows)) < params.MaxRows {
			return p, nil
		}
		last := rows[len(rows)-1]
		params.BeforeAt, params.BeforeID = last.CreatedAt, last.ID
	}
}

// about is what a notification is about: a thread, a file, or neither.
type about struct{ notebook, thread, file string }

// listable reports whether a notification is still its user's to read:
// they are in its notebook and, for one about a note or a file, see that. Leaving a notebook or losing a subnotebook deletes them (see
// accounts); this catches the rest, such as a note moved out of a guest's
// subnotebooks.
func (s *Service) listable(ctx context.Context, userID string, a about) (bool, error) {
	if a.file != "" {
		f, ok, err := s.content.File(ctx, a.file)
		if err != nil || !ok || f.Deleted {
			return false, err
		}
		return s.content.Sees(ctx, userID, a.notebook, "file", a.file)
	}
	if a.thread != "" {
		t, ok, err := s.content.Thread(ctx, a.thread)
		if err != nil {
			return false, err
		}
		if !ok || t.Deleted {
			// Gone for good: what it was about can no longer say who may
			// read it, so nobody does (a guest it was hidden from, above all).
			return false, nil
		}
		return s.content.Sees(ctx, userID, a.notebook, "note_thread", a.thread)
	}
	return s.sees(ctx, userID, a.notebook)
}

// MarkRead marks one of the user's notifications read.
func (s *Service) MarkRead(ctx context.Context, userID, id string) error {
	n, err := s.st.GetNotification(ctx, id)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && n.UserID != userID) {
		return apperr.New(apperr.NotFound, "No such notification.")
	}
	if err != nil {
		return err
	}
	_, err = s.st.MarkNotificationRead(ctx, sqlitedb.MarkNotificationReadParams{ID: id, UserID: userID, Now: sql.NullTime{Time: s.now(), Valid: true}})
	if err == nil {
		s.poke(userID)
	}
	return err
}

// Clear deletes one of the user's notifications for good. Asking again, as a second
// device may, or for someone else's, changes nothing. An email still waiting
// for it finds it gone and isn't sent.
func (s *Service) Clear(ctx context.Context, userID, id string) error {
	err := s.st.ClearNotification(ctx, sqlitedb.ClearNotificationParams{ID: id, UserID: userID})
	if err == nil {
		s.poke(userID)
	}
	return err
}

// ClearAll deletes the user's notifications up to and including through, the newest
// one they have seen. Newer ones stay.
func (s *Service) ClearAll(ctx context.Context, userID, through string) error {
	n, err := s.st.GetNotification(ctx, through)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && n.UserID != userID) {
		return apperr.New(apperr.NotFound, "No such notification.")
	}
	if err != nil {
		return err
	}
	err = s.st.ClearNotificationsThrough(ctx, sqlitedb.ClearNotificationsThroughParams{
		UserID: userID, ThroughAt: n.CreatedAt, ThroughID: n.ID,
	})
	if err == nil {
		s.poke(userID)
	}
	return err
}

// MarkAllRead marks the user's notifications read up to and including
// through, the newest one they have seen. Newer ones stay unread.
func (s *Service) MarkAllRead(ctx context.Context, userID, through string) error {
	n, err := s.st.GetNotification(ctx, through)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && n.UserID != userID) {
		return apperr.New(apperr.NotFound, "No such notification.")
	}
	if err != nil {
		return err
	}
	err = s.st.MarkAllNotificationsRead(ctx, sqlitedb.MarkAllNotificationsReadParams{
		UserID: userID, ThroughAt: n.CreatedAt, ThroughID: n.ID, Now: sql.NullTime{Time: s.now(), Valid: true},
	})
	if err == nil {
		s.poke(userID)
	}
	return err
}
