package syncer

// Links between sections and pages. A link is an ordinary Markdown link
// to an address in the app that names one: ?section=<id> or ?page=<id>, on
// any path. When a section or page is renamed, the links to
// it that still show its old name take the new one, in every document
// that holds one, so a link always shows the current title. doc_links
// lists which documents link to what, so a rename reads only those.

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

// LinkTarget is what a link's address points at, "section" or "page", and
// its ID; both are "" for an address that is not one of the app's: a path
// in it, or a full address of the app's own host. A browser follows
// "//host", a backslash for a slash and a tab inside to another site, so
// none of those is the app's, though shown with a section's or page's
// title (and renamed with it) they would look it.
func LinkTarget(href string) (entity, id string) {
	if strings.ContainsAny(href, "\\ \t\n\r") {
		return "", ""
	}
	u, err := url.Parse(href)
	if err != nil {
		return "", ""
	}
	switch {
	case u.Scheme == "" && strings.HasPrefix(href, "/") && !strings.HasPrefix(href, "//"):
	case (u.Scheme == "http" || u.Scheme == "https") && appHost != "" && strings.ToLower(u.Host) == appHost:
	default:
		return "", ""
	}
	q := u.Query()
	for _, k := range docKinds {
		if id := q.Get(k.target); len(id) == 36 && uuid.Validate(id) == nil {
			return k.target, id
		}
	}
	return "", ""
}

// renameLinks gives the links to a renamed section or page (target) in the
// library's documents its new name, as the server's own edit of each,
// whoever renamed it: a rename reaches documents they cannot see,
// and is never refused for them. The documents are those doc_links says
// link to it, and of those only the ones whose every reader sees the
// target: the new name of a section in a project someone is not in never
// shows in a page they read.
func (s *Service) renameLinks(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, libraryID, target, targetID string, in scope, oldName, newName string, now time.Time) error {
	if strings.TrimSpace(oldName) == "" || oldName == newName {
		return nil
	}
	d := s.st.DB()
	v = serverViewer(v.userID)
	points := func(href string) bool {
		entity, id := LinkTarget(href)
		return entity == target && id == targetID
	}
	for _, k := range docKinds {
		ids, err := queryIDs(ctx, tx, rebind(d.Dialect, "SELECT "+k.parentField+" FROM doc_links"+
			" WHERE library_id = ? AND target = ? AND target_id = ? AND "+k.parentField+" IS NOT NULL"), libraryID, target, targetID)
		if err != nil {
			return err
		}
		for _, id := range ids {
			holder, err := loadRow(ctx, tx, d.Dialect, entities[k.target], id)
			if err != nil {
				return err
			}
			if !holder.exists {
				continue
			}
			docScope, err := scopeOf(ctx, tx, d.Dialect, entities[k.target], holder)
			if err != nil {
				return err
			}
			seen, err := seenByReaders(ctx, q, libraryID, docScope, in)
			if err != nil {
				return err
			}
			if !seen {
				continue
			}
			rows, err := loadDoc(ctx, tx, d.Dialect, k, id)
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
			if !changed || bodyTooLong(k, ydoc.Markdown(next)) {
				continue // a longer name may not fit; the rename goes on
			}
			update, err := ydoc.Replace(updatesOf(rows), next, freshClient())
			if err != nil {
				return err
			}
			if update == nil {
				continue
			}
			if err := s.derivedOp(ctx, q, tx, v, libraryID, k.entity, uuid.Must(uuid.NewV7()).String(), serverHLC(now), map[string]any{
				k.parentField: id, "data": base64.StdEncoding.EncodeToString(update), "deleted_at": nil,
			}, now); err != nil {
				return err
			}
			if err := s.renderDoc(ctx, q, tx, v, libraryID, k, id, "", now); err != nil {
				return err
			}
		}
	}
	return nil
}

// seenByReaders is whether everyone who reads what is in doc's scope sees
// what is in target's.
func seenByReaders(ctx context.Context, q store.Queries, libraryID string, doc, target scope) (bool, error) {
	if target == everyone || doc == target {
		return true, nil
	}
	people, err := everyViewer(ctx, q, libraryID)
	if err != nil {
		return false, err
	}
	for _, v := range people {
		if v.sees(doc) && !v.sees(target) {
			return false, nil
		}
	}
	return true, nil
}

// mayLink is whether Markdown could hold a link to a section or page:
// every such address has one of these in its query.
func mayLink(md string) bool {
	return strings.Contains(md, "page=") || strings.Contains(md, "section=")
}

// linkTarget is one section or page a text links to.
type linkTarget struct{ entity, id string }

// linkTargets are the sections and pages Markdown links to, each once.
func linkTargets(md string) []linkTarget {
	if !mayLink(md) {
		return nil
	}
	var out []linkTarget
	for _, href := range ydoc.Hrefs(ydoc.Parse(md)) {
		entity, id := LinkTarget(href)
		if t := (linkTarget{entity, id}); id != "" && !slices.Contains(out, t) {
			out = append(out, t)
		}
	}
	return out
}

// indexLinks keeps doc_links in step with a section's or a page's body as
// written: fresh is a row just made, which has none yet.
func indexLinks(ctx context.Context, q querier, dialect db.Dialect, k docKind, libraryID, id, md string, fresh bool) error {
	if !fresh {
		if _, err := q.ExecContext(ctx, rebind(dialect, "DELETE FROM doc_links WHERE "+k.parentField+" = ?"), id); err != nil {
			return err
		}
	}
	for _, target := range linkTargets(md) {
		if _, err := q.ExecContext(ctx, rebind(dialect, "INSERT INTO doc_links (library_id, "+k.parentField+", target, target_id)"+
			" VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING"), libraryID, id, target.entity, target.id); err != nil {
			return err
		}
	}
	return nil
}
