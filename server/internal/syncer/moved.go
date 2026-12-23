package syncer

// Moving pages from one scope to another, and how devices hear of it. A page's
// place decides who sees it, with everything on it. When it goes from one
// scope to another, the log says so twice before it says what changed: with a
// marker under the scope the page left and one under the scope it came to, each
// naming the other. A pull answers a marker with the page as it is now, whole,
// or with word that it is gone, and asks where the page is after reading it, so
// that nobody is sent what they may not see. docs/architecture.md, "Moving
// notes", has the reasons.

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
)

// moveData is the data of a marker: the other scope of the move, "" for none (a
// page that came from another library).
type moveData struct {
	Other string `json:"other"`
}

// movedPage is a page that went to another scope, and that scope.
type movedPage struct {
	id string
	to scope
}

// logMarker logs that a page went from or came to a scope, other being the one
// at the far end.
func logMarker(ctx context.Context, q store.Queries, actor, libraryID, pageID string, in, other scope, now time.Time) error {
	seq, err := q.BumpChangeSeq(ctx, libraryID)
	if err != nil {
		return err
	}
	data, err := json.Marshal(moveData{Other: string(other)})
	if err != nil {
		return err
	}
	return q.InsertChange(ctx, sqlitedb.InsertChangeParams{
		LibraryID: libraryID, Seq: seq, Entity: "page", EntityID: pageID, Scope: in.null(),
		PageID: sql.NullString{String: pageID, Valid: true}, Moved: true, Data: string(data), ActorID: actor, Now: now,
	})
}

// logMove logs a page's move between two scopes, before the change itself.
func logMove(ctx context.Context, q store.Queries, actor, libraryID, pageID string, from, to scope, now time.Time) error {
	if err := logMarker(ctx, q, actor, libraryID, pageID, from, to, now); err != nil {
		return err
	}
	return logMarker(ctx, q, actor, libraryID, pageID, to, from, now)
}

// takeAlong puts every page under one that moved where that one is, those in
// the trash too, as part of the same op. It returns those that went to another
// scope. What was written on none of them changes, so neither does when they
// were last changed, which the trash counts from.
func (s *Service) takeAlong(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, libraryID string, r *row, hlc string, now time.Time) ([]movedPage, error) {
	d := s.st.DB()
	e := entities["page"]
	project, _ := r.values["project_id"].(string)
	unfiled, _ := r.values["unfiled_by"].(string)
	ids, err := queryIDs(ctx, tx, rebind(d.Dialect, under+`
		SELECT p.id FROM pages p JOIN under u ON p.id = u.id
		WHERE COALESCE(p.project_id, '') <> ? OR COALESCE(p.unfiled_by, '') <> ? ORDER BY p.id`), r.id, project, unfiled)
	if err != nil || len(ids) == 0 {
		return nil, err
	}
	were, err := s.places(ctx, tx, ids)
	if err != nil {
		return nil, err
	}
	to := ownScope(e, r)
	var out []movedPage
	for _, id := range ids {
		if from := were[id].in; from != to {
			if err := logMove(ctx, q, v.userID, libraryID, id, from, to, now); err != nil {
				return nil, err
			}
			out = append(out, movedPage{id, to})
		}
		if err := s.followKeepingTime(ctx, q, tx, v.userID, libraryID, e, id, hlc,
			map[string]any{"project_id": nilIfEmpty(project), "unfiled_by": nilIfEmpty(unfiled)}, to, now); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// under begins a query with the pages under one, at any depth and those in the
// trash too.
const under = `WITH RECURSIVE under(id) AS (
		SELECT id FROM pages WHERE parent_id = ?
		UNION
		SELECT p.id FROM pages p JOIN under u ON p.parent_id = u.id
	)`

// pagePlace is where a page is.
type pagePlace struct {
	libraryID string
	in        scope
}

// places is where each of some pages is now. One that is gone for good is not
// in it.
func (s *Service) places(ctx context.Context, q querier, ids []string) (map[string]pagePlace, error) {
	out := make(map[string]pagePlace, len(ids))
	for chunk := range slices.Chunk(ids, 500) {
		args := make([]any, len(chunk))
		for i, id := range chunk {
			args[i] = id
		}
		if err := s.readPlaces(ctx, q, out, "id IN ("+marks(len(args))+")", args...); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func (s *Service) readPlaces(ctx context.Context, q querier, out map[string]pagePlace, where string, args ...any) error {
	rows, err := q.QueryContext(ctx, rebind(s.st.DB().Dialect, "SELECT id, library_id, COALESCE(project_id, ''), COALESCE(unfiled_by, '') FROM pages WHERE "+where), args...)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var id, library, project, unfiled string
		if err := rows.Scan(&id, &library, &project, &unfiled); err != nil {
			return err
		}
		in := scope(project)
		if project == "" {
			in = unfiledOf(unfiled)
		}
		out[id] = pagePlace{library, in}
	}
	return rows.Err()
}

// onPage are the entities whose rows hang off a page, in sync order.
var onPage = func() []*entity {
	var out []*entity
	for _, name := range syncOrder {
		if e := entities[name]; e.parentEntity == "page" {
			out = append(out, e)
		}
	}
	return out
}()

// wholePage is a page as it is now and every row on it, those in the trash too,
// as changes to apply in this order, and about how many bytes they are. It is
// nil when the viewer does not see the page, asked again once all was read.
func (s *Service) wholePage(ctx context.Context, v *viewer, libraryID, pageID string, seq int64) ([]Change, int, error) {
	d := s.st.DB()
	e := entities["page"]
	r, err := loadRow(ctx, d, d.Dialect, e, pageID)
	if err != nil || !r.exists || r.libraryID != libraryID || !v.sees(ownScope(e, r)) {
		return nil, 0, err
	}
	var out []Change
	size := 0
	add := func(e *entity, r *row) {
		snap := r.snapshot(e)
		out = append(out, Change{Seq: seq, Entity: e.name, ID: r.id, Fields: snap.Fields, Clocks: snap.Clocks})
		size += rowSize(r)
	}
	add(e, r)
	for _, e := range onPage {
		rows, err := queryRows(ctx, d, d.Dialect, e, " WHERE page_id = ? ORDER BY id", pageID)
		if err != nil {
			return nil, 0, err
		}
		for _, r := range rows {
			add(e, r)
		}
	}
	s.at("whole page read")
	now, err := s.places(ctx, d, []string{pageID})
	if err != nil {
		return nil, 0, err
	}
	if at, there := now[pageID]; !there || at.libraryID != libraryID || !v.sees(at.in) {
		return nil, 0, nil
	}
	return out, size, nil
}

// rowSize is about how many bytes a row is as it is sent.
func rowSize(r *row) int {
	n := 200
	for _, val := range r.values {
		switch x := val.(type) {
		case string:
			n += len(x)
		case jsonText:
			n += len(x)
		}
	}
	return n
}

// at is called at the points of a read where a move may come in between, for
// tests to make one there.
func (s *Service) at(step string) {
	if s.pause != nil {
		s.pause(step)
	}
}

// goneChange tells a device to let go of a page, and nothing else about it.
func goneChange(seq int64, pageID string) Change {
	return Change{Seq: seq, Entity: "page", ID: pageID, Fields: map[string]any{}, Clocks: map[string]string{}, Gone: true}
}

// tellMoved takes whoever no longer sees the pages that moved out of their
// rooms, once the move commits.
func (s *Service) tellMoved(ctx context.Context, libraryID string, pages []movedPage) {
	n, ok := s.notify.(roomNotifier)
	if !ok || len(pages) == 0 {
		return
	}
	// The move is made, whatever became of the request that made it.
	people, err := everyViewer(context.WithoutCancel(ctx), s.st, libraryID)
	if err != nil {
		// Their devices are asked again soon, and hear nothing after that.
		s.log.Warn("rooms of moved pages", "library", libraryID, "err", err)
	}
	for _, p := range pages {
		sees := map[string]bool{}
		for _, v := range people {
			if v.sees(p.to) {
				sees[v.userID] = true
			}
		}
		n.DocClosed(libraryID, pageDoc+p.id, sees)
	}
}

// PageMove asks for pages to be moved together (POST page-moves).
type PageMove struct {
	PageIDs []string
	// ProjectID and ParentID are where to. With neither it is the caller's own
	// Unfiled.
	ProjectID, ParentID string
}

// MaxPagesMoved is how many pages one PageMove may name.
const MaxPagesMoved = 200

// MovePages moves pages in one transaction, all or none, and returns those
// whose place changed, each after the page it is under.
func (s *Service) MovePages(ctx context.Context, userID, libraryID string, m PageMove) ([]Record, error) {
	if len(m.PageIDs) == 0 || len(m.PageIDs) > MaxPagesMoved {
		return nil, fieldError("page_ids", "Give from 1 to %d pages.", MaxPagesMoved)
	}
	asked := map[string]bool{}
	for _, id := range m.PageIDs {
		if asked[id] {
			return nil, fieldError("page_ids", "Give each page once.")
		}
		asked[id] = true
	}
	v, err := s.viewer(ctx, s.st, userID, libraryID)
	if err != nil {
		return nil, err
	}
	d := s.st.DB()
	e := entities["page"]
	var moved []string
	err = s.applyTogether(ctx, v, libraryID, func(q store.Queries, tx *sql.Tx, add func(Op) error) error {
		moved = nil
		// Who they are there as it is now; applyIn refuses the rest of it when
		// that changed since the request began.
		v, err := s.viewer(ctx, q, userID, libraryID)
		if err != nil {
			return err
		}
		project := m.ProjectID
		if m.ParentID != "" {
			parent, err := s.visibleRow(ctx, tx, v, e, m.ParentID, libraryID)
			if err != nil {
				return err
			}
			if parent == nil || parent.values["deleted_at"] != nil {
				return noSuch(e)
			}
			if project, _ = parent.values["project_id"].(string); m.ProjectID != "" && m.ProjectID != project {
				return fieldError("project_id", "The page to move them under is not in that project. Leave project_id out.")
			}
		}
		if project != "" {
			to, err := s.visibleRow(ctx, tx, v, entities["project"], project, libraryID)
			if err != nil {
				return err
			}
			if to == nil || to.values["deleted_at"] != nil {
				return errNoProject
			}
			if v.level(project) < authz.All {
				return rejectionError(roleRefusal("moving pages to it"))
			}
		}
		pages := map[string]*row{}
		for _, id := range m.PageIDs {
			p, err := s.visibleRow(ctx, tx, v, e, id, libraryID)
			if err != nil {
				return err
			}
			if p == nil {
				return noSuch(e)
			}
			if err := v.mayWriteIn(e, ownScope(e, p), authz.All, nil); err != nil {
				return rejectionError(err)
			}
			pages[id] = p
		}
		last, err := lastSortKeyAt(ctx, tx, d.Dialect, v, libraryID, project, m.ParentID)
		if err != nil {
			return err
		}
		for _, id := range m.PageIDs {
			within, err := underAny(ctx, tx, d.Dialect, pages[id], asked)
			if err != nil {
				return err
			}
			p := pages[id].values
			if within || p["parent_id"] == nilIfEmpty(m.ParentID) && p["project_id"] == nilIfEmpty(project) {
				continue // it goes along with that one, or is there already
			}
			if last, err = keyAfter(last); err != nil {
				return fmt.Errorf("a key after the last page: %w", err)
			}
			raw := map[string]json.RawMessage{}
			for name, val := range map[string]any{"project_id": nilIfEmpty(project), "parent_id": nilIfEmpty(m.ParentID), "sort_key": last} {
				raw[name], _ = json.Marshal(val)
			}
			before := ownScope(e, pages[id])
			if err := add(Op{OpID: uuid.NewString(), Entity: "page", ID: id, Fields: raw, rest: &restCond{mode: Update}}); err != nil {
				return err
			}
			moved = append(moved, id)
			if after := scopeFor(project, userID); after != before {
				below, err := pagesUnder(ctx, tx, d.Dialect, id)
				if err != nil {
					return err
				}
				moved = append(moved, below...)
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return s.records(ctx, userID, libraryID, e, moved)
}

// records are some rows as REST shows them, in the order given, without any
// that someone else has moved out of the viewer's sight or deleted for good
// since.
func (s *Service) records(ctx context.Context, userID, libraryID string, e *entity, ids []string) ([]Record, error) {
	v, err := s.viewer(ctx, s.st, userID, libraryID)
	if err != nil {
		return nil, err
	}
	d := s.st.DB()
	byID := make(map[string]Record, len(ids))
	for chunk := range slices.Chunk(ids, 200) {
		args := []any{libraryID}
		for _, id := range chunk {
			args = append(args, id)
		}
		recs, err := queryRecords(ctx, d, d.Dialect, e, " WHERE library_id = ? AND id IN ("+marks(len(chunk))+")", args...)
		if err != nil {
			return nil, err
		}
		seen, err := s.seen(ctx, e, v, recs)
		if err != nil {
			return nil, err
		}
		for _, r := range seen {
			byID[r.ID] = r
		}
	}
	out := make([]Record, 0, len(ids))
	for _, id := range ids {
		if r, ok := byID[id]; ok {
			out = append(out, r)
		}
	}
	return out, nil
}

// scopeFor is the scope of what is in a project, or with none in someone's
// Unfiled.
func scopeFor(project, userID string) scope {
	if project != "" {
		return scope(project)
	}
	return unfiledOf(userID)
}

// pagesUnder are the pages under one, each after the page it is under.
func pagesUnder(ctx context.Context, q querier, dialect db.Dialect, id string) ([]string, error) {
	var out []string
	level := []string{id}
	for range maxPageDepth + 1 {
		var next []string
		for chunk := range slices.Chunk(level, 500) {
			args := make([]any, len(chunk))
			for i, id := range chunk {
				args[i] = id
			}
			ids, err := queryIDs(ctx, q, rebind(dialect, "SELECT id FROM pages WHERE parent_id IN ("+marks(len(args))+") ORDER BY id"), args...)
			if err != nil {
				return nil, err
			}
			next = append(next, ids...)
		}
		if len(next) == 0 {
			break
		}
		out = append(out, next...)
		level = next
	}
	return out, nil
}

// underAny is whether a page is under one of those asked for.
func underAny(ctx context.Context, q querier, dialect db.Dialect, r *row, asked map[string]bool) (bool, error) {
	at, _ := r.values["parent_id"].(string)
	for range maxPageDepth + 1 {
		if at == "" {
			return false, nil
		}
		if asked[at] {
			return true, nil
		}
		var above sql.NullString
		if err := q.QueryRowContext(ctx, rebind(dialect, "SELECT parent_id FROM pages WHERE id = ?"), at).Scan(&above); err != nil {
			return false, err
		}
		at = above.String
	}
	return false, nil
}

// lastSortKeyAt is the last key the server can follow among the pages the
// viewer sees under parent, or with none at the top of a project, or with no
// project of their own Unfiled.
func lastSortKeyAt(ctx context.Context, tx *sql.Tx, dialect db.Dialect, v *viewer, libraryID, project, parent string) (string, error) {
	e := entities["page"]
	switch {
	case parent != "":
		return lastKey(ctx, tx, dialect, v, e, libraryID, "parent_id = ?", parent)
	case project != "":
		return lastKey(ctx, tx, dialect, v, e, libraryID, "parent_id IS NULL AND project_id = ?", project)
	}
	return lastKey(ctx, tx, dialect, v, e, libraryID, "parent_id IS NULL AND unfiled_by = ?", v.userID)
}
