package syncer

// The history of a note's text: its body after each editing
// session, thinned as it ages (pruneVersions). Typing (through the
// document) joins the person's own current session, whoever else types
// meanwhile, while they keep at it with gaps of no more than sessionGap, and
// until it is sessionLength old or the text it would write over is largely
// gone (isCut). A body written whole (a restore, a REST write) is a version
// of its own and ends everyone's session, so the text as it was before a
// restore stays. An edit of the document that a device says is a restore
// (Op.Restore) does the same.

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
)

// How a text's history thins. Every version is kept for keepAll; from then
// until keepHours, the last and the longest of each hour; and after that the
// last and the longest of each day, by the server's clock in UTC. The
// longest is kept so that text wiped by mistake is there even when the last
// version of its hour or day is what was left.
const (
	keepAll   = 48 * time.Hour
	keepHours = 30 * 24 * time.Hour
)

// maxVersions is how many versions of a body are kept, but for the last of
// each day, and maxEvents how many of a note's locks and unlocks, and how many
// changes of its tags, apart from them.
const (
	maxVersions = 500
	maxEvents   = 100
)

// maxHistory is how many bytes of one text's history are kept, but for the
// last version of each day: fifty versions of a text of the largest size,
// thousands of an ordinary one.
var maxHistory int64 = 50_000_000

// sessionLength is how long one version goes on taking a person's typing: a
// long sitting without a pause leaves one for each such stretch of it.
const sessionLength = 15 * time.Minute

// recordVersion keeps a document's new body in its history. The first
// time, the body it had before goes in first.
func recordVersion(ctx context.Context, q querier, dialect db.Dialect, noteID, notebookID, actor, before, body string, typed bool, now time.Time) error {
	of := " FROM note_versions WHERE note_id = ? AND event = ''"
	var one int
	err := q.QueryRowContext(ctx, rebind(dialect, "SELECT 1"+of+" LIMIT 1"), noteID).Scan(&one)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		if before != "" {
			if err := insertVersion(ctx, q, dialect, noteID, notebookID, "", before, "", now.Add(-time.Microsecond)); err != nil {
				return err
			}
		}
	case err != nil:
		return err
	case !typed:
		if err := endSessions(ctx, q, dialect, noteID, now); err != nil {
			return err
		}
	default:
		id, err := openSession(ctx, q, dialect, noteID, actor, body, now)
		if err != nil {
			return err
		}
		if id != "" {
			_, err := q.ExecContext(ctx, rebind(dialect, "UPDATE note_versions SET body = ?, updated_at = ? WHERE id = ?"), body, now, id)
			return err
		}
	}
	if err := insertVersion(ctx, q, dialect, noteID, notebookID, actor, body, "", now); err != nil {
		return err
	}
	return pruneVersions(ctx, q, dialect, noteID, now)
}

// openSession is the version a person's typing joins, or "" when it begins a
// new one. It promises that a version is written over only by the person
// whose session it is, within sessionGap of their last edit and
// sessionLength of its first, and never by a text that lacks much of what it
// holds.
func openSession(ctx context.Context, q querier, dialect db.Dialect, noteID, actor, body string, now time.Time) (string, error) {
	var id, was string
	err := q.QueryRowContext(ctx, rebind(dialect, "SELECT id, body FROM note_versions WHERE note_id = ?"+
		" AND event = '' AND actor_id = ? AND updated_at >= ? AND created_at > ? ORDER BY updated_at DESC, id DESC LIMIT 1"),
		noteID, actor, now.Add(-sessionGap), now.Add(-sessionLength)).Scan(&id, &was)
	if errors.Is(err, sql.ErrNoRows) || err == nil && isCut(was, body) {
		return "", nil
	}
	return id, err
}

// endSessions makes sure no later typing joins a version there is now. A
// version's created_at is only ever read as when its session began, so one
// that began longer ago than sessionLength has ended.
func endSessions(ctx context.Context, q querier, dialect db.Dialect, noteID string, now time.Time) error {
	ended := now.Add(-sessionLength)
	_, err := q.ExecContext(ctx, rebind(dialect, "UPDATE note_versions SET created_at = ? WHERE note_id = ?"+
		" AND event = '' AND created_at > ?"), ended, noteID, ended)
	return err
}

func insertVersion(ctx context.Context, q querier, dialect db.Dialect, noteID, notebookID, actor, body, event string, at time.Time) error {
	_, err := q.ExecContext(ctx, rebind(dialect, "INSERT INTO note_versions (id, notebook_id, note_id"+
		", actor_id, body, event, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"),
		uuid.Must(uuid.NewV7()).String(), notebookID, noteID, nilIfEmpty(actor), body, event, at, at)
	return err
}

// recordLock puts a lock or unlock in a note's history, as who and when.
func recordLock(ctx context.Context, q querier, dialect db.Dialect, notebookID, noteID, actor string, locked bool, now time.Time) error {
	event := eventUnlocked
	if locked {
		event = eventLocked
	}
	if err := insertVersion(ctx, q, dialect, noteID, notebookID, actor, "", event, now); err != nil {
		return err
	}
	return pruneEvents(ctx, q, dialect, noteID, eventLocked, eventUnlocked)
}

// tagsChanged is what a change of a note's tags put on and took off, as its history
// keeps it where a version has the body.
type tagsChanged struct {
	Added   []string `json:"added"`
	Removed []string `json:"removed"`
}

// recordTags puts a change of a note's tags in its history: which, by whom and when.
func recordTags(ctx context.Context, q querier, dialect db.Dialect, notebookID, noteID, actor string, before, after any, now time.Time) error {
	was, is := tagsOf(before), tagsOf(after)
	not := func(list, in []string) []string {
		return slices.DeleteFunc(slices.Clone(list), func(t string) bool { return slices.Contains(in, t) })
	}
	c := tagsChanged{Added: not(is, was), Removed: not(was, is)}
	if len(c.Added)+len(c.Removed) == 0 {
		return nil // only their order
	}
	raw, err := json.Marshal(c)
	if err != nil {
		return err
	}
	if err := insertVersion(ctx, q, dialect, noteID, notebookID, actor, string(raw), eventTagged, now); err != nil {
		return err
	}
	return pruneEvents(ctx, q, dialect, noteID, eventTagged)
}

// pruneEvents deletes a note's events of some kinds past the newest maxEvents of them.
func pruneEvents(ctx context.Context, q querier, dialect db.Dialect, noteID string, kinds ...string) error {
	of := "note_id = ? AND event IN ('" + strings.Join(kinds, "', '") + "')"
	_, err := q.ExecContext(ctx, rebind(dialect, "DELETE FROM note_versions WHERE "+of+
		" AND id NOT IN (SELECT id FROM note_versions WHERE "+of+" ORDER BY created_at DESC, id DESC LIMIT ?)"), noteID, noteID, maxEvents)
	return err
}

// pruneVersions thins a text's history (thin). Locks and tags are counted apart,
// so that locking and unlocking never pushes out what the note said.
func pruneVersions(ctx context.Context, q querier, dialect db.Dialect, noteID string, now time.Time) error {
	// The size is read from the row's header, not the body.
	rows, err := q.QueryContext(ctx, rebind(dialect, "SELECT id, octet_length(body), updated_at FROM note_versions WHERE note_id = ?"+
		" AND event = '' ORDER BY updated_at DESC, id DESC"), noteID)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	var all []stored
	for rows.Next() {
		var v stored
		if err := rows.Scan(&v.id, &v.size, &v.at); err != nil {
			return err
		}
		all = append(all, v)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	_ = rows.Close()
	for _, id := range thin(all, now) {
		if _, err := q.ExecContext(ctx, rebind(dialect, "DELETE FROM note_versions WHERE id = ?"), id); err != nil {
			return err
		}
	}
	return nil
}

// stored is a version as thin weighs it: its size in bytes, and when its
// session ended.
type stored struct {
	id   string
	size int64
	at   time.Time
}

// thin picks which of a text's versions, newest first, are to go. It
// promises that the last version of every day a text was written on stays,
// and that everything from the last keepAll does while there is room. Past
// maxVersions or maxHistory, the first to go are those that are not the last
// or the longest of their hour, the oldest of them first; then those that
// are not of their day; and then the days' longest.
func thin(versions []stored, now time.Time) []string {
	const (
		plain = iota
		ofHour
		longestOfDay
		lastOfDay
	)
	hours, days := map[time.Time][2]int{}, map[time.Time][2]int{} // the last and the longest
	note := func(m map[time.Time][2]int, k time.Time, i int) {
		of, seen := m[k]
		switch {
		case !seen:
			m[k] = [2]int{i, i}
		case versions[i].size > versions[of[1]].size:
			m[k] = [2]int{of[0], i}
		}
	}
	hour := func(v stored) time.Time { return v.at.UTC().Truncate(time.Hour) }
	day := func(v stored) time.Time { return v.at.UTC().Truncate(24 * time.Hour) }
	for i, v := range versions {
		note(hours, hour(v), i)
		note(days, day(v), i)
	}
	worth := make([]int, len(versions))
	gone := make([]bool, len(versions))
	count, total := 0, int64(0)
	for i, v := range versions {
		h, d := hours[hour(v)], days[day(v)]
		switch i {
		case d[0]:
			worth[i] = lastOfDay
		case d[1]:
			worth[i] = longestOfDay
		case h[0], h[1]:
			worth[i] = ofHour
		}
		age := now.Sub(v.at)
		if age > keepAll && worth[i] < ofHour || age > keepHours && worth[i] < longestOfDay {
			gone[i] = true
			continue
		}
		count++
		total += v.size
	}
	for least := plain; least < lastOfDay; least++ {
		for i := len(versions) - 1; i >= 0 && (count > maxVersions || total > maxHistory); i-- {
			if !gone[i] && worth[i] == least {
				gone[i] = true
				count--
				total -= versions[i].size
			}
		}
	}
	var out []string
	for i, v := range versions {
		if gone[i] {
			out = append(out, v.id)
		}
	}
	return out
}

// NoteVersion is one version of a note's text: who left it so, and when their
// session ended. A lock or unlock of the note is one too, and a change of its tags, saying
// who and when.
type NoteVersion struct {
	ID        string `json:"id"`
	ActorID   string `json:"actorId"`
	ActorName string `json:"actorName"`
	Body      string `json:"body"`
	// Event is locked or unlocked for a lock or unlock of a note, and tagged for
	// a change of its tags, whose Body is empty; empty for a version of the text.
	Event string `json:"event,omitempty"`
	// Added and Removed are the tags that a change of them put on and took off.
	Added   []string  `json:"added,omitempty"`
	Removed []string  `json:"removed,omitempty"`
	At      time.Time `json:"at"`
}

// NoteVersions is a note's history, newest first, for someone who may read it:
// all of it, what the note said before they could see it too.
func (s *Service) NoteVersions(ctx context.Context, userID, notebookID, noteID string) ([]NoteVersion, error) {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return nil, err
	}
	d := s.st.DB()
	e := entities["note"]
	r, err := loadRow(ctx, d, d.Dialect, e, noteID)
	if err != nil {
		return nil, err
	}
	in := ownScope(e, r)
	if !r.exists || r.notebookID != notebookID || !v.sees(in) {
		return nil, noSuch(e)
	}
	if err := v.mayReadHistory(in); err != nil {
		return nil, err
	}
	// Named as the activity names them: a guest sees "Someone" for
	// someone they share no subnotebook with.
	hidden, err := s.hiddenFrom(ctx, v, notebookID)
	if err != nil {
		return nil, err
	}
	rows, err := d.QueryContext(ctx, rebind(d.Dialect, "SELECT v.id, COALESCE(v.actor_id, ''), COALESCE(u.name, ''), v.body, v.event, v.updated_at"+
		" FROM note_versions v LEFT JOIN users u ON u.id = v.actor_id WHERE v.notebook_id = ? AND v.note_id = ? ORDER BY v.updated_at DESC, v.id DESC"), notebookID, noteID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []NoteVersion{}
	for rows.Next() {
		var dv NoteVersion
		if err := rows.Scan(&dv.ID, &dv.ActorID, &dv.ActorName, &dv.Body, &dv.Event, &dv.At); err != nil {
			return nil, err
		}
		dv.ActorName = nameFor(hidden, dv.ActorID, dv.ActorName)
		if hidden[dv.ActorID] {
			dv.ActorID = ""
		}
		dv.At = dv.At.UTC()
		if dv.Event == eventTagged {
			var c tagsChanged
			if err := json.Unmarshal([]byte(dv.Body), &c); err != nil {
				return nil, fmt.Errorf("version %s: %w", dv.ID, err)
			}
			dv.Body, dv.Added, dv.Removed = "", c.Added, c.Removed
		}
		out = append(out, dv)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	_ = rows.Close()
	// It may have moved while it was read.
	now, err := s.places(ctx, d, []string{noteID})
	if err != nil {
		return nil, err
	}
	if at, there := now[noteID]; !there || at.notebookID != notebookID || !v.sees(at.in) {
		return nil, noSuch(e)
	}
	return out, nil
}
