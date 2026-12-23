package syncer

import (
	"context"
	"time"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/store"
)

// Applied describes one accepted op to a Watcher: the row before and
// after, and which fields the op set.
type Applied struct {
	Entity    string
	ID        string
	LibraryID string
	ActorID   string
	// Created is true when the op made the row.
	Created  bool
	Accepted []string
	// Values is the row after the op, Before the row before it (empty when
	// created). Values are strings, bools, int64s, time.Times or nil.
	Values map[string]any
	Before map[string]any
	// Unfiled is whether the row is in someone's Unfiled, where nobody else is
	// to hear of it.
	Unfiled bool
	// Along are the pages that moved with a page, those under it.
	Along []string
	// At is when the server applied it, and Clock when it was made, by
	// its HLC.
	At    time.Time
	Clock time.Time
	// Via is the API token it came through, if any. FromDoc says it was the
	// live document writing a page's text, as it does while typing.
	Via     string
	FromDoc bool
	// Fields is the row as REST shows it, worked out only if asked for.
	Fields func() map[string]any
}

type viaKey struct{}

// WithVia marks what is done under this context as coming through an API token.
func WithVia(ctx context.Context, tokenName string) context.Context {
	return context.WithValue(ctx, viaKey{}, tokenName)
}

func viaOf(ctx context.Context) string {
	name, _ := ctx.Value(viaKey{}).(string)
	return name
}

// Watchers is several Watchers as one.
type Watchers []Watcher

// Applied tells each in turn; the first error fails the push.
func (ws Watchers) Applied(ctx context.Context, q store.Queries, a Applied) error {
	for _, w := range ws {
		if err := w.Applied(ctx, q, a); err != nil {
			return err
		}
	}
	return nil
}

// Committed tells each.
func (ws Watchers) Committed() {
	for _, w := range ws {
		w.Committed()
	}
}

// Watcher hears about every accepted op inside the op's transaction, so
// work it queues (notifications) exists exactly when the change does, and
// once a push has committed. An error from Applied fails the push, so it
// should only queue work, never deliver it.
type Watcher interface {
	Applied(ctx context.Context, q store.Queries, a Applied) error
	Committed()
}

// SetWatcher connects a Watcher.
func (s *Service) SetWatcher(w Watcher) { s.watch = w }

// ThreadBrief is what notifications need of a thread on a page.
type ThreadBrief struct {
	ID, PageID, LibraryID string
	Place
	// PageTitle is what the page is called.
	PageTitle string
	Deleted   bool
}

// Place is where a page is: in a project, or in someone's Unfiled, which they
// alone see. Whoever is told of the page must see it (Sees), which this does not
// say.
type Place struct {
	ProjectID, UnfiledBy string
}

// Thread describes a thread on a page. It counts as deleted while it,
// its page, or what the page is in, is in the trash.
func (s *Service) Thread(ctx context.Context, threadID string) (ThreadBrief, bool, error) {
	d := s.st.DB()
	r, err := loadRow(ctx, d, d.Dialect, entities["page_thread"], threadID)
	if err != nil || !r.exists {
		return ThreadBrief{}, false, err
	}
	pageID, _ := r.values["page_id"].(string)
	page, ok, err := s.Page(ctx, pageID)
	if err != nil || !ok {
		return ThreadBrief{}, false, err
	}
	return ThreadBrief{
		ID: r.id, PageID: pageID, LibraryID: r.libraryID, Place: page.Place,
		PageTitle: page.Title, Deleted: r.values["deleted_at"] != nil || page.Deleted,
	}, true, nil
}

// PageBrief is what notifications need to know about a page.
type PageBrief struct {
	ID, LibraryID string
	Place
	// Title is what the page is called.
	Title string
	// Deleted is true for a page in the trash, or in a project that is.
	Deleted bool
}

// Page describes a page, and reports false if there is no such page.
func (s *Service) Page(ctx context.Context, pageID string) (PageBrief, bool, error) {
	d := s.st.DB()
	page, err := loadRow(ctx, d, d.Dialect, entities["page"], pageID)
	if err != nil || !page.exists {
		return PageBrief{}, false, err
	}
	p := PageBrief{ID: page.id, LibraryID: page.libraryID}
	p.Title = nameOf(page.values)
	p.ProjectID, _ = page.values["project_id"].(string)
	p.UnfiledBy, _ = page.values["unfiled_by"].(string)
	p.Deleted = page.values["deleted_at"] != nil
	if p.ProjectID != "" {
		of, err := loadRow(ctx, d, d.Dialect, entities["project"], p.ProjectID)
		if err != nil {
			return PageBrief{}, false, err
		}
		p.Deleted = p.Deleted || of.values["deleted_at"] != nil
	}
	return p, true, nil
}

// ThreadPeople are who wrote in a thread, and who began it.
func (s *Service) ThreadPeople(ctx context.Context, threadID string) ([]string, error) {
	d := s.st.DB()
	return queryIDs(ctx, d, rebind(d.Dialect,
		"SELECT author_id FROM page_comments WHERE thread_id = ? AND deleted_at IS NULL UNION SELECT created_by FROM page_threads WHERE id = ? ORDER BY 1"),
		threadID, threadID)
}

// Sees reports whether a user is a member of the library who may see a row
// of it right now.
func (s *Service) Sees(ctx context.Context, userID, libraryID, entity, id string) (bool, error) {
	v, err := s.viewer(ctx, s.st, userID, libraryID)
	if apperr.KindOf(err) == apperr.NotFound {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	d := s.st.DB()
	e := entities[entity]
	r, err := loadRow(ctx, d, d.Dialect, e, id)
	if err != nil || !r.exists || r.libraryID != libraryID {
		return false, err
	}
	in, err := scopeOf(ctx, d, d.Dialect, e, r)
	return err == nil && v.sees(in), err
}

func queryIDs(ctx context.Context, q querier, query string, args ...any) ([]string, error) {
	rows, err := q.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}
