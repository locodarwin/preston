package syncer

// The sections of a project: its parts, chapters, scenes, and front and
// back matter, in one tree. Any kind may sit in any other, since books
// differ; the tree keeps only to its project, to a depth, and to being a
// tree.

import (
	"context"
	"database/sql"
	"slices"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
)

// maxSectionDepth is how deep sections go, the top one counted.
const maxSectionDepth = 6

// checkSection holds a section to the tree when it is made, moved or
// brought back: its parent is in the same project, is not the section or
// inside it, and leaves room above for the section and what is in it.
func (s *Service) checkSection(ctx context.Context, tx *sql.Tx, r *row, accepted []string, libraryID string) error {
	placed := !r.exists || slices.Contains(accepted, "parent_id")
	restored := slices.Contains(accepted, "deleted_at") && r.values["deleted_at"] == nil
	parent, _ := r.values["parent_id"].(string)
	if !placed && !restored || parent == "" {
		return nil
	}
	d := s.st.DB()
	above := 0
	for at := parent; at != ""; {
		if at == r.id {
			return refuse(apperr.Invalid, "parent_id", "A section cannot go inside itself.")
		}
		if above++; above >= maxSectionDepth {
			return refuse(apperr.Invalid, "parent_id", "Sections go %d deep at most.", maxSectionDepth)
		}
		p, err := loadRow(ctx, tx, d.Dialect, entities["section"], at)
		if err != nil {
			return err
		}
		if !p.exists || p.libraryID != libraryID {
			return refuse(apperr.Invalid, "parent_id", "parent_id points at a section that does not exist.")
		}
		if p.values["project_id"] != r.values["project_id"] {
			return refuse(apperr.Invalid, "parent_id", "A section's parent must be in the same project.")
		}
		at, _ = p.values["parent_id"].(string)
	}
	if !r.exists {
		return nil
	}
	below, err := sectionHeight(ctx, tx, d.Dialect, r.id)
	if err != nil {
		return err
	}
	if above+1+below > maxSectionDepth {
		return refuse(apperr.Invalid, "parent_id", "Sections go %d deep at most, and this one holds others.", maxSectionDepth)
	}
	return nil
}

// sectionHeight is how many levels of sections are under one, those in the
// trash left out: they are held to the depth when they come back.
func sectionHeight(ctx context.Context, q querier, dialect db.Dialect, id string) (int, error) {
	var height sql.NullInt64
	// The bound ends the walk whatever the rows hold.
	err := q.QueryRowContext(ctx, rebind(dialect, `WITH RECURSIVE under(id, level) AS (
			SELECT id, 1 FROM sections WHERE parent_id = ? AND deleted_at IS NULL
			UNION
			SELECT s.id, u.level + 1 FROM sections s JOIN under u ON s.parent_id = u.id
			WHERE s.deleted_at IS NULL AND u.level <= ?
		)
		SELECT MAX(level) FROM under`), id, maxSectionDepth).Scan(&height)
	return int(height.Int64), err
}
