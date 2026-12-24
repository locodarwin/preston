package syncer

// Links between notes. A link is an ordinary Markdown link to an address in the
// app that names one: ?note=<id>, on any path. When what a note is called
// changes, by its title or by the first line of one that has none, the links to
// it that still show its old name take the new one, in every note that holds
// one, so a link always shows the current name. note_links lists which notes
// link to what, so a rename reads only those.

import (
	"context"
	"database/sql"
	"encoding/base64"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/ydoc"
)

// appHost is the host of the app's own address (PRESTON_BASE_URL), whose full
// addresses are the app's too: SetAppAddress, at start.
var appHost string

// SetAppAddress names the app's own address, so a link given in full (one
// copied from the browser) is read as a link in the app.
func SetAppAddress(base string) {
	appHost = ""
	if u, err := url.Parse(base); err == nil {
		appHost = strings.ToLower(u.Host)
	}
}

// LinkTarget is the ID of the note a link's address points at, or "" for an
// address that is not one of the app's: a path in it, or a full address of the
// app's own host. A browser follows "//host", a backslash for a slash and a tab
// inside to another site, so none of those is the app's, though shown with a
// note's name (and renamed with it) they would look it.
func LinkTarget(href string) string {
	if strings.ContainsAny(href, "\\ \t\n\r") {
		return ""
	}
	u, err := url.Parse(href)
	if err != nil {
		return ""
	}
	switch {
	case u.Scheme == "" && strings.HasPrefix(href, "/") && !strings.HasPrefix(href, "//"):
	case (u.Scheme == "http" || u.Scheme == "https") && appHost != "" && strings.ToLower(u.Host) == appHost:
	default:
		return ""
	}
	if id := u.Query().Get("note"); len(id) == 36 && uuid.Validate(id) == nil {
		return id
	}
	return ""
}

// renamesDeep is how far a new name goes on from note to note: a note without a
// title that begins with a link is called by that link's words, so its own name
// changes with them. Two that begin with links to each other would go on for
// as long as a name can be.
const renamesDeep = 4

type renameKey struct{}

// renamed gives the links to a note its new name (renameLinks), when it has one.
func (s *Service) renamed(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, notebookID string, r *row, was, is string, now time.Time) error {
	deep, _ := ctx.Value(renameKey{}).(int)
	if was == is || deep >= renamesDeep {
		return nil
	}
	return s.renameLinks(context.WithValue(ctx, renameKey{}, deep+1), q, tx, v, notebookID, r.id, ownScope(entities["note"], r), was, is, now)
}

// renameLinks gives the links to a renamed note (target) in the notebook's notes
// its new name, as the server's own edit of each, whoever renamed it: a rename
// reaches notes they cannot see, and is never refused for them. The notes are
// those note_links says link to it, and of those only the ones whose every
// reader sees the target: the new name of a note in someone's Unfiled, or in a
// subnotebook someone is not in, never shows in a note they read.
func (s *Service) renameLinks(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, notebookID, target string, in scope, oldName, newName string, now time.Time) error {
	d := s.st.DB()
	actor := v.actor
	v = serverViewer(v.userID)
	v.actor = actor
	points := func(href string) bool { return LinkTarget(href) == target }
	ids, err := queryIDs(ctx, tx, rebind(d.Dialect, "SELECT note_id FROM note_links WHERE notebook_id = ? AND target_id = ? ORDER BY note_id"), notebookID, target)
	if err != nil || len(ids) == 0 {
		return err
	}
	places, err := s.places(ctx, tx, ids)
	if err != nil {
		return err
	}
	people, err := everyViewer(ctx, q, notebookID)
	if err != nil {
		return err
	}
	for _, id := range ids {
		if at, there := places[id]; !there || !seenByReaders(people, at.in, in) {
			continue
		}
		rows, err := loadDoc(ctx, tx, d.Dialect, id)
		if err != nil {
			return err
		}
		if len(rows) == 0 {
			continue
		}
		doc, err := ydoc.Read(updatesOf(rows)...)
		if err != nil {
			return err
		}
		next, changed := ydoc.RenameLinks(doc, points, oldName, newName)
		if !changed || bodyTooLong(ydoc.Markdown(next)) {
			continue // a longer name may not fit; the rename goes on
		}
		update, err := ydoc.Replace(updatesOf(rows), next, freshClient())
		if err != nil {
			return err
		}
		if update == nil {
			continue
		}
		if err := s.derivedOp(ctx, q, tx, v, notebookID, updateRows, uuid.Must(uuid.NewV7()).String(), serverHLC(now), map[string]any{
			"note_id": id, "data": base64.StdEncoding.EncodeToString(update), "deleted_at": nil,
		}, now); err != nil {
			return err
		}
		if err := s.renderDoc(ctx, q, tx, v, notebookID, id, "", now); err != nil {
			return err
		}
	}
	return nil
}

// seenByReaders is whether everyone who reads what is in doc's scope sees
// what is in target's.
func seenByReaders(people []*viewer, doc, target scope) bool {
	for _, v := range people {
		if v.sees(doc) && !v.sees(target) {
			return false
		}
	}
	return true
}

// linkTargets are the notes Markdown links to, each once.
func linkTargets(md string) []string {
	if !strings.Contains(md, "note=") {
		return nil
	}
	var out []string
	for _, href := range ydoc.Hrefs(ydoc.Parse(md)) {
		if id := LinkTarget(href); id != "" && !slices.Contains(out, id) {
			out = append(out, id)
		}
	}
	return out
}

// indexLinks keeps note_links in step with a note's body as written: fresh is a
// row just made, which has none yet.
func indexLinks(ctx context.Context, q querier, dialect db.Dialect, notebookID, id, md string, fresh bool) error {
	if !fresh {
		if _, err := q.ExecContext(ctx, rebind(dialect, "DELETE FROM note_links WHERE note_id = ?"), id); err != nil {
			return err
		}
	}
	for _, target := range linkTargets(md) {
		if _, err := q.ExecContext(ctx, rebind(dialect, "INSERT INTO note_links (notebook_id, note_id, target_id)"+
			" VALUES (?, ?, ?) ON CONFLICT DO NOTHING"), notebookID, id, target); err != nil {
			return err
		}
	}
	return nil
}
