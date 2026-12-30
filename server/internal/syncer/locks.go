package syncer

// Locked notes. A note can be locked against accidents: while its
// locked_by names someone, nobody changes its title, text, tags, font or
// place, deletes it, adds or takes away its files and drawings, or comments on
// it, until someone unlocks it. It is not a permission: anyone who may
// edit the note may lock or unlock it. A note under it may still be made under
// a locked note, since that leaves the note as it is; but a note with a
// locked note anywhere under it is not moved or deleted, since that would
// take the locked one with it. A whole subnotebook that goes to another notebook
// moves no note from its place in it, so locked notes go along.

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"time"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/notename"
	"github.com/locodarwin/preston/server/internal/store"
)

// LockedMessage is what a change to a locked note is refused with,
// everywhere: sync and REST.
const LockedMessage = "This note is locked. Unlock it to change it."

// LockedCode tells a refusal for a lock apart, in a push's results and a
// REST error: the app offers to copy what was typed.
const LockedCode = "note_locked"

// lockFields are a note's lock, written together.
var lockFields = []string{"locked_by", "locked_at"}

// besideFields are where a note is shown, which is no change to what it says: a locked note
// is pinned or put away as any other.
var besideFields = []string{"pinned_at", "archived_at"}

// Note history events for a lock, and for a change of its tags
// (note_versions.event).
const (
	eventLocked   = "locked"
	eventUnlocked = "unlocked"
	eventTagged   = "tagged"
)

func lockRefusal(field, format string, args ...any) error {
	r := refuse(apperr.Conflict, field, format, args...).(*rejection)
	r.code = LockedCode
	return r
}

// checkLock refuses an op that would change a locked note, or something
// that hangs off one (its document, threads, comments, files and
// drawings). The server's own follow-ups (a document's rendered body, its
// merged rows, links renamed for a note renamed elsewhere) go through.
func checkLock(ctx context.Context, tx *sql.Tx, dialect db.Dialect, e *entity, r *row, previous map[string]any, accepted []string, op Op) error {
	if op.derived {
		return nil
	}
	if e.name == "note" {
		return checkNoteLock(ctx, tx, dialect, r, previous, accepted, op)
	}
	if e.parentEntity != "note" {
		return nil
	}
	noteID, _ := r.values["note_id"].(string)
	if noteID == "" {
		return nil
	}
	notebookID, lockedBy, found, err := noteLock(ctx, tx, dialect, noteID)
	if err != nil {
		return err
	}
	// A note of another notebook is no note here, which checkRefs says:
	// whether it is locked is not this notebook's to know.
	if found && notebookID == r.notebookID && lockedBy {
		return lockRefusal("", "%s", LockedMessage)
	}
	return nil
}

// noteLock reads whether a note is locked, and its notebook.
func noteLock(ctx context.Context, q querier, dialect db.Dialect, noteID string) (notebookID string, locked, found bool, err error) {
	var by sql.NullString
	err = q.QueryRowContext(ctx, rebind(dialect, "SELECT notebook_id, locked_by FROM notes WHERE id = ?"), noteID).Scan(&notebookID, &by)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, false, nil
	}
	return notebookID, by.Valid, err == nil, err
}

func checkNoteLock(ctx context.Context, tx *sql.Tx, dialect db.Dialect, r *row, previous map[string]any, accepted []string, op Op) error {
	others := slices.DeleteFunc(slices.Clone(accepted), func(name string) bool {
		return slices.Contains(lockFields, name) || slices.Contains(besideFields, name)
	})
	if len(others) == 0 || !r.exists {
		return nil
	}
	wasLocked, isLocked := previous["locked_by"] != nil, r.values["locked_by"] != nil
	// Locked before this op and still locked after it: unlocking and
	// changing in one op is an unlock first.
	if wasLocked && isLocked {
		return lockRefusal(others[0], "%s", LockedMessage)
	}
	// Moving or deleting a note takes its notes under it with it.
	moving := slices.ContainsFunc(others, func(name string) bool { return slices.Contains(placeFields, name) })
	deleting := slices.Contains(others, "deleted_at") && r.values["deleted_at"] != nil
	if !moving && !deleting {
		return nil
	}
	title, found, err := lockedUnder(ctx, tx, dialect, r.id, "")
	if err != nil || !found {
		return err
	}
	what := "move"
	if deleting {
		what = "delete"
	}
	return lockRefusal(others[0], "The note %q under this one is locked. Unlock it to %s this note.", title, what)
}

// fillLockedAt gives a note's lock its time: the server sets locked_at
// under the edit's own clock, whenever
// locked_by comes to name someone (no one, or someone else, before), and
// clears it with the lock. Whatever time a write gave is not taken. A file's check-out is stamped the same way (checked_out_at).
func fillLockedAt(r *row, previous map[string]any, atClock string, op Op, accepted *[]string) {
	fillHeldAt(r, previous, atClock, op, accepted, "locked_by", "locked_at")
}

// fillHeldAt is fillLockedAt for any pair of who holds a row and since when.
func fillHeldAt(r *row, previous map[string]any, atClock string, op Op, accepted *[]string, byField, atField string) {
	if op.trusted {
		return
	}
	if i := slices.Index(*accepted, atField); i >= 0 {
		*accepted = slices.Delete(*accepted, i, i+1)
		r.values[atField] = previous[atField]
		if atClock == "" {
			delete(r.clocks, atField)
		} else {
			r.clocks[atField] = atClock
		}
	}
	if !slices.Contains(*accepted, byField) {
		return
	}
	var at any
	switch {
	case r.values[byField] == nil:
	case r.exists && previous[byField] == r.values[byField]:
		return // the same holder, written again
	default:
		t := hlcTime(op.HLC).Truncate(time.Microsecond)
		if t.IsZero() {
			return
		}
		at = t
	}
	r.values[atField] = at
	r.clocks[atField] = clockAfter(op.HLC, atClock)
	*accepted = append(*accepted, atField)
}

// lockedUnder finds a locked note anywhere under a note, among those not
// in the trash, and gives what it is called. One that but locked doesn't count.
func lockedUnder(ctx context.Context, q querier, dialect db.Dialect, noteID, but string) (string, bool, error) {
	var title, day, body string
	err := q.QueryRowContext(ctx, rebind(dialect, `WITH RECURSIVE under(id) AS (
			SELECT id FROM notes WHERE parent_id = ? AND deleted_at IS NULL
			UNION
			SELECT p.id FROM notes p JOIN under u ON p.parent_id = u.id WHERE p.deleted_at IS NULL
		)
		SELECT p.title, COALESCE(p.day, ''), p.body FROM notes p JOIN under u ON p.id = u.id
		WHERE p.locked_by IS NOT NULL AND p.locked_by <> ? ORDER BY p.sort_key, p.id LIMIT 1`), noteID, but).Scan(&title, &day, &body)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	return notename.Shown(notename.Titled(title, day), body), err == nil, err
}

// Checked-out files. A file in Files can be checked out by one person at a
// time while they change it elsewhere (in Word, say): until they check it
// in, nobody else adds a version of it, by any route, deletes it or
// deletes or brings back one of its versions, so nobody's work is written
// over. Reading, downloading, renaming, moving and linking it stay open
// to everyone. Anyone who may add a version may check a file out; only
// the holder checks it in, and the subnotebook's owner, and owners and admins
// of the notebook in one that is not private, may release someone
// else's check-out, which tells the holder (notify). Unlike a note's
// lock, a check-out guards someone's unsaved work.

// CheckedOutCode tells a refusal for a check-out apart, in a push's
// results, a REST error and an upload's answer.
const CheckedOutCode = "file_checked_out"

// checkCheckout refuses an op that would change what a check-out holds
// for anyone but its holder: a file's new or changed versions, deleting the
// file, a folder deleted with such a file in it, and taking or releasing
// someone else's check-out without the right. The server's own versions
// for an upload are held to it like any write, for the uploader.
func checkCheckout(ctx context.Context, q store.Queries, tx *sql.Tx, dialect db.Dialect, v *viewer, e *entity, r *row, previous map[string]any, accepted []string, op Op, now time.Time) error {
	if op.derived {
		return nil
	}
	switch e.name {
	case "file":
		return checkFileCheckout(ctx, q, tx, dialect, v, r, previous, accepted, now)
	case "file_version":
		// A version is made by an upload, and its deleted_at is all anyone
		// writes: deleting one, or bringing it back, changes what the file is.
		if r.exists && !slices.Contains(accepted, "deleted_at") {
			return nil
		}
		fileID, _ := r.values["file_id"].(string)
		notebookID, holder, at, found, err := fileHolder(ctx, tx, dialect, fileID)
		if err != nil || !found || notebookID != r.notebookID || holder == "" || v.is(holder) {
			return err
		}
		then := "A new version can be added once it's checked in."
		if r.exists {
			then = "Its versions can be deleted once it's checked in."
		}
		return checkedOut(ctx, q, "", v.actor, holder, at, now, then)
	case "folder":
		deleting := slices.Contains(accepted, "deleted_at") && r.values["deleted_at"] != nil && previous["deleted_at"] == nil
		if !deleting || !r.exists {
			return nil
		}
		name, holder, at, found, err := checkedOutUnder(ctx, tx, dialect, r.id, v.actor)
		if err != nil || !found {
			return err
		}
		return checkedOutIn(ctx, q, v.actor, name, holder, at, now)
	}
	return nil
}

func checkFileCheckout(ctx context.Context, q store.Queries, tx *sql.Tx, dialect db.Dialect, v *viewer, r *row, previous map[string]any, accepted []string, now time.Time) error {
	if !r.exists {
		return nil
	}
	before, _ := previous["checked_out_by"].(string)
	at := previous["checked_out_at"]
	after, _ := r.values["checked_out_by"].(string)
	if slices.Contains(accepted, "checked_out_by") && before != after {
		switch {
		// Taking someone's check-out, or releasing it without the right.
		case before != "" && !v.is(before) && (after != "" || !v.mayRelease(&row{values: previous})):
			return checkedOut(ctx, q, "checked_out_by", v.actor, before, at, now, "Only they can check it in, or an owner or admin can release it.")
		case after != "" && r.values["deleted_at"] != nil:
			return refuse(apperr.Invalid, "checked_out_by", "This file is in the trash. Bring it back before checking it out.")
		}
	}
	// Deleting it while someone else holds it, before this op and after.
	deleting := slices.Contains(accepted, "deleted_at") && r.values["deleted_at"] != nil && previous["deleted_at"] == nil
	if deleting && before != "" && !v.is(before) && after == before {
		return checkedOut(ctx, q, "deleted_at", v.actor, before, at, now, "It can be deleted once it's checked in.")
	}
	return nil
}

// fileHolder reads who has a file checked out and since when, and its
// notebook.
func fileHolder(ctx context.Context, q querier, dialect db.Dialect, fileID string) (notebookID, holder string, at any, found bool, err error) {
	var by sql.NullString
	var when sql.NullTime
	err = q.QueryRowContext(ctx, rebind(dialect, "SELECT notebook_id, checked_out_by, checked_out_at FROM files WHERE id = ?"), fileID).Scan(&notebookID, &by, &when)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", nil, false, nil
	}
	if when.Valid {
		at = when.Time.UTC()
	}
	return notebookID, by.String, at, err == nil, err
}

// checkedOutUnder finds a live file anywhere under a folder that someone
// other than who checked it out, and gives its name and holder.
func checkedOutUnder(ctx context.Context, q querier, dialect db.Dialect, folderID, userID string) (name, holder string, at any, found bool, err error) {
	var when sql.NullTime
	err = q.QueryRowContext(ctx, rebind(dialect, `WITH RECURSIVE under(id) AS (
			SELECT CAST(? AS TEXT) AS id
			UNION
			SELECT c.id FROM folders c JOIN under u ON c.parent_id = u.id WHERE c.deleted_at IS NULL
		)
		SELECT f.name, f.checked_out_by, f.checked_out_at FROM files f JOIN under u ON f.folder_id = u.id
		WHERE f.deleted_at IS NULL AND f.checked_out_by IS NOT NULL AND f.checked_out_by <> ?
		ORDER BY f.name, f.id LIMIT 1`), folderID, userID).Scan(&name, &holder, &when)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", nil, false, nil
	}
	if when.Valid {
		at = when.Time.UTC()
	}
	return name, holder, at, err == nil, err
}

// checkedOut is the refusal for a change a check-out holds, naming who has
// the file and since when, in the words and time zone of whoever is refused.
func checkedOut(ctx context.Context, q store.Queries, field, userID, holder string, at any, now time.Time, then string) error {
	r := refuse(apperr.Conflict, field, "%s has this file checked out%s. %s", holderName(ctx, q, holder), since(ctx, q, userID, at, now), then).(*rejection)
	r.code = CheckedOutCode
	return r
}

// checkedOutIn is checkedOut for a folder holding a file someone has.
func checkedOutIn(ctx context.Context, q store.Queries, userID, name, holder string, at any, now time.Time) error {
	r := refuse(apperr.Conflict, "deleted_at", "%s has %q in this folder checked out%s. The folder can be deleted once it's checked in.",
		holderName(ctx, q, holder), name, since(ctx, q, userID, at, now)).(*rejection)
	r.code = CheckedOutCode
	return r
}

func holderName(ctx context.Context, q store.Queries, holder string) string {
	if u, err := q.GetUser(ctx, holder); err == nil && u.Name != "" {
		return u.Name
	}
	return "Someone"
}

// since is " since Mon, Dec 7, 2:14 PM" as someone reads dates, or nothing
// when the time is not known.
func since(ctx context.Context, q store.Queries, userID string, at any, now time.Time) string {
	t, ok := at.(time.Time)
	if !ok || t.IsZero() {
		return ""
	}
	u, err := q.GetUser(ctx, userID)
	if err != nil {
		return ""
	}
	return " since " + CheckedOutSince(u, t, now)
}

// CheckedOutSince writes when a file was checked out as someone reads
// dates: "Mon, Dec 7, 2:14 PM" in their time zone.
func CheckedOutSince(u store.User, at, now time.Time) string {
	loc := accounts.Location(u)
	style := accounts.DateStyleOf(u)
	local := at.In(loc)
	return style.Day(local, true, now.In(loc)) + ", " + style.Time(local.Format("15:04"))
}

// Forget ends the check-outs of someone who is leaving Preston, in a notebook
// they leave behind, through the merge as any edit would, so every member's
// devices hear of it. What they wrote for others stays. What they alone
// could see goes with the account itself (accounts.DeleteAccount).
func (s *Service) Forget(ctx context.Context, notebookID, userID string) error {
	d := s.st.DB()
	// The server acts for them: an owner's view, so nothing is refused.
	v := serverViewer(userID)
	since, err := s.st.GetChangeSeq(ctx, notebookID)
	if err != nil {
		return err
	}
	changed := false
	// Their check-outs end as if they checked the files in: nobody else
	// could, and an owner or admin need not release each.
	held, err := queryIDs(ctx, d, rebind(d.Dialect,
		"SELECT id FROM files WHERE notebook_id = ? AND checked_out_by = ? ORDER BY id"), notebookID, userID)
	if err != nil {
		return err
	}
	for _, id := range held {
		f, err := loadRow(ctx, d, d.Dialect, entities["file"], id)
		if err != nil {
			return err
		}
		op := s.serverOp("file", id, map[string]any{"checked_out_by": nil, "checked_out_at": nil})
		op.HLC = stampAfter(s.now(), f.clocks, []string{"checked_out_by", "checked_out_at"})
		res, applied, err := s.apply(ctx, v, notebookID, op)
		if err != nil {
			return err
		}
		if res.Status == "rejected" {
			s.log.Warn("check-out not ended", "row", id, "reason", res.Message)
		}
		changed = changed || applied
	}
	if !changed {
		return nil
	}
	return s.changed(ctx, notebookID, since)
}
