package syncer

// Spaces: the trees of pages a project or a series has, its bible and its
// notes. A space's owner never changes. When a story bible becomes a series'
// bible, the project's space names the series' in moved_to_id, and its pages
// go there: the IDs of both are worked out from their owners, so whichever
// device makes the series' bible first makes the one every other would, and
// a series that has one already takes the pages in beside its own. What
// still arrives for the project's space afterward (from a device that was
// offline) follows them, for as long as the project is in that series.

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/store"
)

// spaceKinds are what a space is for.
var spaceKinds = []string{"bible", "notes"}

// remade is an op that makes a space that is there already: a device made
// it offline, not knowing. Only that gives a kind, which never changes.
func remade(e *entity, r *row, op Op) bool {
	_, given := op.Fields["kind"]
	return e.name == "space" && r.exists && given
}

// keepSpace leaves a space that is made again as it was where the device
// left it at its defaults: it did not know the space had a name, or that
// its pages had moved. What it had is put back under a clock just after the
// op's, so that the device takes it.
func keepSpace(r *row, previous map[string]any, op Op, accepted, news *[]string) {
	for _, name := range []string{"name", "moved_to_id"} {
		was, is := previous[name], r.values[name]
		if !slices.Contains(*accepted, name) || is != nil && is != "" || was == nil || was == "" {
			continue
		}
		correct(r, previous, op, name, was, accepted, news)
	}
}

// guestMayMakeSpace is whether a guest's op on a space there already does
// no more than make it again: guests make a shared project's bible or notes
// when they are the first to write in it, but it is not theirs to change.
func guestMayMakeSpace(r *row, op Op, news []string) bool {
	return remade(entities["space"], r, op) && !slices.ContainsFunc(news, func(name string) bool {
		return name != "deleted_at" || r.values[name] != nil
	})
}

// checkSpace holds a space that hands its pages on to the one place they may
// go: the same kind of space of the series its project is in.
func (s *Service) checkSpace(ctx context.Context, tx *sql.Tx, r *row, previous map[string]any, accepted []string) error {
	to, _ := r.values["moved_to_id"].(string)
	if !slices.Contains(accepted, "moved_to_id") || to == "" || previous["moved_to_id"] == to {
		return nil
	}
	d := s.st.DB()
	target, err := loadRow(ctx, tx, d.Dialect, entities["space"], to)
	if err != nil {
		return err
	}
	var series sql.NullString
	if project, _ := r.values["project_id"].(string); project != "" {
		if err := tx.QueryRowContext(ctx, rebind(d.Dialect, "SELECT series_id FROM projects WHERE id = ?"), project).Scan(&series); err != nil {
			return err
		}
	}
	switch {
	case !series.Valid || target.values["series_id"] != series.String:
		return refuse(apperr.Invalid, "moved_to_id", "A project's pages can only become those of the series the project is in.")
	case target.values["kind"] != r.values["kind"]:
		return refuse(apperr.Invalid, "moved_to_id", "A compendium can only become a compendium, and notes only notes.")
	case target.values["deleted_at"] != nil:
		return refuse(apperr.Invalid, "moved_to_id", "The series' pages are in the trash. Bring them back first.")
	}
	return nil
}

// checkSpaceLink holds a link to a bible to naming one, for someone else.
func (s *Service) checkSpaceLink(ctx context.Context, tx *sql.Tx, r *row) error {
	if r.exists {
		return nil
	}
	space, err := loadRow(ctx, tx, s.st.DB().Dialect, entities["space"], r.values["space_id"].(string))
	if err != nil {
		return err
	}
	if space.values["kind"] != "bible" {
		return refuse(apperr.Invalid, "space_id", "Only a compendium can be used by other projects and series.")
	}
	for _, owner := range []string{"project_id", "series_id"} {
		if r.values[owner] != nil && r.values[owner] == space.values[owner] {
			return refuse(apperr.Invalid, owner, "That is whose compendium it is already.")
		}
	}
	if of, _ := space.values["project_id"].(string); of != "" {
		p, err := loadRow(ctx, tx, s.st.DB().Dialect, entities["project"], of)
		if err != nil {
			return err
		}
		if p.values["private"] == true {
			// The link would tell others that there is such a book.
			return refuse(apperr.Invalid, "space_id", "Another project can't use the compendium of a private book.")
		}
	}
	return nil
}

// spaceNow is where what is sent for a space goes: the space itself, or the
// one its pages moved to, unless that one is in the trash.
func spaceNow(ctx context.Context, q querier, dialect db.Dialect, libraryID, id string) (string, error) {
	var to string
	err := q.QueryRowContext(ctx, rebind(dialect, `SELECT t.id FROM spaces s JOIN spaces t ON t.id = s.moved_to_id
		WHERE s.id = ? AND s.library_id = ? AND t.deleted_at IS NULL`), id, libraryID).Scan(&to)
	if errors.Is(err, sql.ErrNoRows) {
		return id, nil
	}
	return to, err
}

// settlePage puts a page made or moved in the space it belongs in: its
// parent's, and for one at the top the space it names, or where that one's
// pages went. The parent decides, so a page is never in one space under a
// page of another, whichever of two devices' moves came last. When that is
// not the space the op left the page in, the server's word on it is newer
// than the op's, and the device that sent it is put right.
func (s *Service) settlePage(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, r *row, previous map[string]any, op Op, before scope, libraryID string, accepted, news *[]string, now time.Time) error {
	if r.exists && !slices.Contains(*accepted, "space_id") && !slices.Contains(*accepted, "parent_id") {
		return nil
	}
	if r.exists && !v.sees(before) {
		return nil // refused next, without a word about the page it names
	}
	if err := s.landPage(ctx, q, tx, v, r, previous, op, libraryID, accepted, news, now); err != nil {
		return err
	}
	d := s.st.DB()
	at, _ := r.values["space_id"].(string)
	in, err := spaceNow(ctx, tx, d.Dialect, libraryID, at)
	if err != nil {
		return err
	}
	if parentID, _ := r.values["parent_id"].(string); parentID != "" {
		missing := refuse(apperr.Invalid, "parent_id", "parent_id points at a page that does not exist.")
		var library, space string
		err := tx.QueryRowContext(ctx, rebind(d.Dialect, "SELECT library_id, space_id FROM pages WHERE id = ?"), parentID).Scan(&library, &space)
		if errors.Is(err, sql.ErrNoRows) || err == nil && library != libraryID {
			return missing
		}
		if err != nil {
			return err
		}
		// To someone who cannot see it, a page does not exist either.
		of, err := scopeOf(ctx, tx, d.Dialect, entities["page"], &row{id: parentID, values: map[string]any{"space_id": space}})
		if err != nil {
			return err
		}
		if !v.sees(of) {
			return missing
		}
		if _, given := op.Fields["space_id"]; op.rest != nil && given && space != in {
			return refuse(apperr.Invalid, "space_id", "A page is in the same space as its parent. To move it to the top of another, set parent_id to null as well.")
		}
		in = space
	}
	if in == at {
		return nil
	}
	correct(r, previous, op, "space_id", in, accepted, news)
	return nil
}

// followMoves carries out what an accepted op moves beyond its own row: the
// pages under a page that changed space, and the pages of a space that hands
// them on, those in the trash too. It returns the people whose access that
// changed and who were reset for it.
func (s *Service) followMoves(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, libraryID string, e *entity, r *row, previous map[string]any, accepted, news []string, op Op, now time.Time) ([]string, error) {
	d := s.st.DB()
	switch {
	case e.name == "page" && r.exists && slices.Contains(news, "space_id"):
		ids, err := queryIDs(ctx, tx, rebind(d.Dialect, `WITH RECURSIVE under(id) AS (
				SELECT id FROM pages WHERE parent_id = ?
				UNION
				SELECT p.id FROM pages p JOIN under u ON p.parent_id = u.id
			)
			SELECT p.id FROM pages p JOIN under u ON p.id = u.id WHERE p.space_id <> ? ORDER BY p.id`), r.id, r.values["space_id"])
		if err != nil {
			return nil, err
		}
		// The people this shows them to, or hides them from, are those the
		// page itself was reset for.
		return nil, s.movePages(ctx, q, tx, v, libraryID, ids, r.values["space_id"].(string), op.HLC, now)
	case e.name == "space" && slices.Contains(accepted, "moved_to_id") && r.values["moved_to_id"] != nil:
		return s.handOn(ctx, q, tx, v, libraryID, r.id, op.HLC, now)
	case e.name == "space" && r.exists && slices.Contains(news, "deleted_at") && r.values["deleted_at"] == nil:
		// Back from the trash: what was sent for a space whose pages came
		// here, and stayed there meanwhile, follows now.
		from, err := queryIDs(ctx, tx, rebind(d.Dialect, "SELECT id FROM spaces WHERE moved_to_id = ? ORDER BY id"), r.id)
		if err != nil {
			return nil, err
		}
		var reset []string
		for _, id := range from {
			more, err := s.handOn(ctx, q, tx, v, libraryID, id, op.HLC, now)
			if err != nil {
				return nil, err
			}
			reset = append(reset, more...)
		}
		return reset, nil
	case e.name == "space_link" && slices.Contains(accepted, "deleted_at") && r.values["deleted_at"] == nil:
		return nil, s.handOnLinks(ctx, q, tx, v, libraryID, r.values["space_id"].(string), op.HLC, now)
	case e.name == "project" && r.exists && slices.Contains(news, "series_id"):
		// Out of the series: the pages stay with it, and the project's own
		// space takes new ones again. A link to the bible its pages went to
		// keeps them in its writer's sight.
		moved, err := queryRows(ctx, tx, d.Dialect, entities["space"], " WHERE project_id = ? AND moved_to_id IS NOT NULL ORDER BY id", r.id)
		if err != nil {
			return nil, err
		}
		for _, m := range moved {
			if err := s.follow(ctx, q, tx, v.userID, libraryID, entities["space"], m.id, op.HLC, map[string]any{"moved_to_id": nil}, ownScope(entities["space"], m), now); err != nil {
				return nil, err
			}
			if m.values["kind"] != "bible" {
				continue
			}
			fields := map[string]any{"space_id": m.values["moved_to_id"], "project_id": r.id, "series_id": nil, "deleted_at": nil}
			id := workedIDOf(entities["space_link"], libraryID, fields)
			if err := s.derivedOp(ctx, q, tx, v, libraryID, "space_link", id, op.HLC, fields, now); err != nil {
				return nil, err
			}
		}
	}
	return nil, nil
}

// handOn moves a space's pages, and the links to it, to the space it names
// in moved_to_id.
func (s *Service) handOn(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, libraryID, spaceID, hlc string, now time.Time) ([]string, error) {
	d := s.st.DB()
	to, err := spaceNow(ctx, tx, d.Dialect, libraryID, spaceID)
	if err != nil || to == spaceID {
		return nil, err
	}
	if err := s.handOnLinks(ctx, q, tx, v, libraryID, spaceID, hlc, now); err != nil {
		return nil, err
	}
	ids, err := queryIDs(ctx, tx, rebind(d.Dialect, "SELECT id FROM pages WHERE space_id = ? ORDER BY id"), spaceID)
	if err != nil || len(ids) == 0 {
		return nil, err
	}
	scopes, err := scopesOf(ctx, tx, d.Dialect, entities["page"], []*row{
		{id: spaceID, values: map[string]any{"space_id": spaceID}},
		{id: to, values: map[string]any{"space_id": to}},
	})
	if err != nil {
		return nil, err
	}
	reset, err := resetAcross(ctx, q, libraryID, scopes[spaceID], scopes[to])
	if err != nil {
		return nil, err
	}
	return reset, s.movePages(ctx, q, tx, v, libraryID, ids, to, hlc, now)
}

// handOnLinks gives the space a space's pages moved to the links to it, so
// that what used the one bible uses the other. The series itself needs none.
func (s *Service) handOnLinks(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, libraryID, spaceID, hlc string, now time.Time) error {
	d := s.st.DB()
	to, err := spaceNow(ctx, tx, d.Dialect, libraryID, spaceID)
	if err != nil || to == spaceID {
		return err
	}
	target, err := loadRow(ctx, tx, d.Dialect, entities["space"], to)
	if err != nil {
		return err
	}
	links, err := queryRows(ctx, tx, d.Dialect, entities["space_link"], " WHERE space_id = ? AND deleted_at IS NULL ORDER BY id", spaceID)
	if err != nil {
		return err
	}
	for _, l := range links {
		if err := s.follow(ctx, q, tx, v.userID, libraryID, entities["space_link"], l.id, hlc, map[string]any{"deleted_at": now}, ownScope(entities["space_link"], l), now); err != nil {
			return err
		}
		if l.values["series_id"] != nil && l.values["series_id"] == target.values["series_id"] {
			continue
		}
		fields := map[string]any{"space_id": to, "project_id": l.values["project_id"], "series_id": l.values["series_id"], "deleted_at": nil}
		id := workedIDOf(entities["space_link"], libraryID, fields)
		if err := s.derivedOp(ctx, q, tx, v, libraryID, "space_link", id, hlc, fields, now); err != nil {
			return err
		}
	}
	return nil
}

// movePages puts pages in a space. The caller has seen to the people this
// shows them to or hides them from.
func (s *Service) movePages(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, libraryID string, ids []string, to, hlc string, now time.Time) error {
	e := entities["page"]
	in, err := scopeOf(ctx, tx, s.st.DB().Dialect, e, &row{id: to, values: map[string]any{"space_id": to}})
	if err != nil {
		return err
	}
	for _, id := range ids {
		if err := s.follow(ctx, q, tx, v.userID, libraryID, e, id, hlc, map[string]any{"space_id": to}, in, now); err != nil {
			return err
		}
	}
	return nil
}

// follow sets fields on a row as part of what an op of hlc did to another,
// and logs it for the row's scope. It is as if the op had done it: a later
// move of the row, made on a device before this one reached the server,
// still wins. A row in the trash keeps its time there.
func (s *Service) follow(ctx context.Context, q store.Queries, tx *sql.Tx, actor, libraryID string, e *entity, id, hlc string, fields map[string]any, in scope, now time.Time) error {
	d := s.st.DB()
	var raw string
	if err := tx.QueryRowContext(ctx, rebind(d.Dialect, "SELECT clocks FROM "+e.table+" WHERE id = ?"), id).Scan(&raw); err != nil {
		return err
	}
	r := &row{id: id, libraryID: libraryID, values: fields, clocks: map[string]string{}}
	if err := json.Unmarshal([]byte(raw), &r.clocks); err != nil {
		return err
	}
	var sets []string
	var args []any
	var names []string
	for name, val := range fields {
		r.clocks[name] = clockAfter(hlc, r.clocks[name])
		names = append(names, name)
		sets = append(sets, name+" = ?")
		args = append(args, val)
	}
	clocks, err := json.Marshal(r.clocks)
	if err != nil {
		return err
	}
	args = append(args, string(clocks), now, id)
	if _, err := tx.ExecContext(ctx, rebind(d.Dialect, "UPDATE "+e.table+" SET "+strings.Join(sets, ", ")+
		", clocks = ?, updated_at = CASE WHEN deleted_at IS NULL THEN ? ELSE updated_at END WHERE id = ?"), args...); err != nil {
		return err
	}
	return logChange(ctx, q, actor, libraryID, e, r, names, in, now)
}
