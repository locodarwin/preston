package syncer

// The history of a page's text: its body after each editing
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
	"errors"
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
// each day, and maxEvents how many of a page's locks and unlocks, apart from
// them.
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
func recordVersion(ctx context.Context, q querier, dialect db.Dialect, pageID, libraryID, actor, before, body string, typed bool, now time.Time) error {
	of := " FROM page_versions WHERE page_id = ? AND event = ''"
	var one int
	err := q.QueryRowContext(ctx, rebind(dialect, "SELECT 1"+of+" LIMIT 1"), pageID).Scan(&one)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		if before != "" {
			if err := insertVersion(ctx, q, dialect, pageID, libraryID, "", before, "", now.Add(-time.Microsecond)); err != nil {
				return err
			}
		}
	case err != nil:
		return err
	case !typed:
		if err := endSessions(ctx, q, dialect, pageID, now); err != nil {
			return err
		}
	default:
		id, err := openSession(ctx, q, dialect, pageID, actor, body, now)
		if err != nil {
			return err
		}
		if id != "" {
			_, err := q.ExecContext(ctx, rebind(dialect, "UPDATE page_versions SET body = ?, updated_at = ? WHERE id = ?"), body, now, id)
			return err
		}
	}
	if err := insertVersion(ctx, q, dialect, pageID, libraryID, actor, body, "", now); err != nil {
		return err
	}
	return pruneVersions(ctx, q, dialect, pageID, now)
}

// openSession is the version a person's typing joins, or "" when it begins a
// new one. It promises that a version is written over only by the person
// whose session it is, within sessionGap of their last edit and
// sessionLength of its first, and never by a text that lacks much of what it
// holds.
func openSession(ctx context.Context, q querier, dialect db.Dialect, pageID, actor, body string, now time.Time) (string, error) {
	var id, was string
	err := q.QueryRowContext(ctx, rebind(dialect, "SELECT id, body FROM page_versions WHERE page_id = ?"+
		" AND event = '' AND actor_id = ? AND updated_at >= ? AND created_at > ? ORDER BY updated_at DESC, id DESC LIMIT 1"),
		pageID, actor, now.Add(-sessionGap), now.Add(-sessionLength)).Scan(&id, &was)
	if errors.Is(err, sql.ErrNoRows) || err == nil && isCut(was, body) {
		return "", nil
	}
	return id, err
}

// endSessions makes sure no later typing joins a version there is now. A
// version's created_at is only ever read as when its session began, so one
// that began longer ago than sessionLength has ended.
func endSessions(ctx context.Context, q querier, dialect db.Dialect, pageID string, now time.Time) error {
	ended := now.Add(-sessionLength)
	_, err := q.ExecContext(ctx, rebind(dialect, "UPDATE page_versions SET created_at = ? WHERE page_id = ?"+
		" AND event = '' AND created_at > ?"), ended, pageID, ended)
	return err
}

func insertVersion(ctx context.Context, q querier, dialect db.Dialect, pageID, libraryID, actor, body, event string, at time.Time) error {
	_, err := q.ExecContext(ctx, rebind(dialect, "INSERT INTO page_versions (id, library_id, page_id"+
		", actor_id, body, event, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"),
		uuid.Must(uuid.NewV7()).String(), libraryID, pageID, nilIfEmpty(actor), body, event, at, at)
	return err
}

// recordLock puts a lock or unlock in a page's history, as who and when.
func recordLock(ctx context.Context, q querier, dialect db.Dialect, libraryID, pageID, actor string, locked bool, now time.Time) error {
	event := eventUnlocked
	if locked {
		event = eventLocked
	}
	if err := insertVersion(ctx, q, dialect, pageID, libraryID, actor, "", event, now); err != nil {
		return err
	}
	return pruneEvents(ctx, q, dialect, pageID)
}

// pruneEvents deletes a page's locks and unlocks past its newest maxEvents.
func pruneEvents(ctx context.Context, q querier, dialect db.Dialect, pageID string) error {
	const of = "page_id = ? AND event <> ''"
	_, err := q.ExecContext(ctx, rebind(dialect, "DELETE FROM page_versions WHERE "+of+
		" AND id NOT IN (SELECT id FROM page_versions WHERE "+of+" ORDER BY created_at DESC, id DESC LIMIT ?)"), pageID, pageID, maxEvents)
	return err
}

// pruneVersions thins a text's history (thin). Locks are counted apart, so
// that locking and unlocking never pushes out what the page said.
func pruneVersions(ctx context.Context, q querier, dialect db.Dialect, pageID string, now time.Time) error {
	// The size is read from the row's header, not the body.
	rows, err := q.QueryContext(ctx, rebind(dialect, "SELECT id, octet_length(body), updated_at FROM page_versions WHERE page_id = ?"+
		" AND event = '' ORDER BY updated_at DESC, id DESC"), pageID)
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
		if _, err := q.ExecContext(ctx, rebind(dialect, "DELETE FROM page_versions WHERE id = ?"), id); err != nil {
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

// PageVersion is one version of a page's text: who left it so, and when their
// session ended. A lock or unlock of the page is one too, saying who and when.
type PageVersion struct {
	ID        string `json:"id"`
	ActorID   string `json:"actorId"`
	ActorName string `json:"actorName"`
	Body      string `json:"body"`
	// Event is locked or unlocked for a lock or unlock of a page, whose
	// Body is empty; empty for a version of the text.
	Event string    `json:"event,omitempty"`
	At    time.Time `json:"at"`
}

// PageVersions is a page's history, newest first, for someone who may read it:
// all of it, what the page said before they could see it too.
func (s *Service) PageVersions(ctx context.Context, userID, libraryID, pageID string) ([]PageVersion, error) {
	v, err := s.viewer(ctx, s.st, userID, libraryID)
	if err != nil {
		return nil, err
	}
	d := s.st.DB()
	e := entities["page"]
	r, err := loadRow(ctx, d, d.Dialect, e, pageID)
	if err != nil {
		return nil, err
	}
	in := ownScope(e, r)
	if !r.exists || r.libraryID != libraryID || !v.sees(in) {
		return nil, noSuch(e)
	}
	if err := v.mayReadHistory(in); err != nil {
		return nil, err
	}
	// Named as the activity names them: a guest sees "Someone" for
	// someone they share no project with.
	hidden, err := s.hiddenFrom(ctx, v, libraryID)
	if err != nil {
		return nil, err
	}
	rows, err := d.QueryContext(ctx, rebind(d.Dialect, "SELECT v.id, COALESCE(v.actor_id, ''), COALESCE(u.name, ''), v.body, v.event, v.updated_at"+
		" FROM page_versions v LEFT JOIN users u ON u.id = v.actor_id WHERE v.library_id = ? AND v.page_id = ? ORDER BY v.updated_at DESC, v.id DESC"), libraryID, pageID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []PageVersion{}
	for rows.Next() {
		var dv PageVersion
		if err := rows.Scan(&dv.ID, &dv.ActorID, &dv.ActorName, &dv.Body, &dv.Event, &dv.At); err != nil {
			return nil, err
		}
		dv.ActorName = nameFor(hidden, dv.ActorID, dv.ActorName)
		if hidden[dv.ActorID] {
			dv.ActorID = ""
		}
		dv.At = dv.At.UTC()
		out = append(out, dv)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	_ = rows.Close()
	// It may have moved while it was read.
	now, err := s.places(ctx, d, []string{pageID})
	if err != nil {
		return nil, err
	}
	if at, there := now[pageID]; !there || at.libraryID != libraryID || !v.sees(at.in) {
		return nil, noSuch(e)
	}
	return out, nil
}
