package syncer

// A note's body is its document written as Markdown, and is written again only when
// the document changes. When the renderer learns to write something that it left out
// before, or writes it in other words, what is stored stays as it was until then: in
// search, in the history, and for whoever reads it over the API. So it is written again
// once for each such renderer.

import (
	"context"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"slices"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/ydoc"
)

const (
	// rendererSetting is the instance setting that says which renderer the bodies were last
	// looked over with. A backup from before that doesn't have it, so they are looked
	// over again once it is put back.
	rendererSetting = "body_renderer"
	// bodyRenderer goes up when the renderer writes a document otherwise than before.
	bodyRenderer = "1"
)

// writeBody writes a document as a note's body. Tests put another in its place.
var writeBody = ydoc.Markdown

// Rewritten is what RewriteBodies did.
type Rewritten struct {
	// Bodies is how many were written again. Failed is how many were left as they
	// were, for a document that can't be read or an error, which the log names.
	Bodies, Failed int
}

// RewriteBodies writes the bodies again that the server would write otherwise now, once
// for each bodyRenderer. Stopped halfway, or when the database failed it, it begins again
// the next time, and finds those it did as they should be.
func (s *Service) RewriteBodies(ctx context.Context) (Rewritten, error) {
	var n Rewritten
	if v, _, err := s.st.InstanceSetting(ctx, rendererSetting); err != nil || v == bodyRenderer {
		return n, err
	}
	ids, err := queryIDs(ctx, s.st.DB(), "SELECT id FROM notes ORDER BY id")
	if err != nil {
		return n, err
	}
	var failed error
	for _, id := range ids {
		written, err := s.rewriteBody(ctx, id)
		switch {
		case ctx.Err() != nil:
			return n, ctx.Err()
		case err != nil:
			// It must hold up neither the others nor the server. A document that can't be
			// read can't be the next time either.
			var corrupt base64.CorruptInputError
			if !errors.Is(err, errUnreadable) && !errors.As(err, &corrupt) {
				failed = err
			}
			s.log.Warn("a note's text could not be written again, so it stays as it was", "note", id, "err", err)
			n.Failed++
		case written:
			n.Bodies++
		}
	}
	if failed != nil {
		return n, failed
	}
	return n, s.st.SetInstanceSetting(ctx, rendererSetting, bodyRenderer)
}

var errUnreadable = errors.New("unreadable document")

// bodyNow is a note's row, its body as the server writes it now, and what is to be done:
// the body stored is another, or note_links lists other notes than it links to.
type bodyNow struct {
	row           *row
	md            string
	differs, list bool
}

func (s *Service) bodyNow(ctx context.Context, q querier, id string) (b *bodyNow, err error) {
	defer func() {
		if p := recover(); p != nil {
			b, err = nil, fmt.Errorf("%w: the renderer failed on it: %v", errUnreadable, p)
		}
	}()
	dialect := s.st.DB().Dialect
	r, err := loadRow(ctx, q, dialect, entities["note"], id)
	if err != nil || !r.exists {
		return &bodyNow{row: r}, err
	}
	rows, err := loadDoc(ctx, q, dialect, id)
	if err != nil || len(rows) == 0 {
		return &bodyNow{row: r}, err
	}
	doc, err := ydoc.Read(updatesOf(rows)...)
	if err != nil {
		return nil, errors.Join(errUnreadable, err)
	}
	b = &bodyNow{row: r, md: writeBody(doc)}
	if bodyTooLong(b.md) {
		return nil, fmt.Errorf("%w: it would be longer than a note may be", errUnreadable)
	}
	b.differs = b.md != r.values["body"]
	listed, err := queryIDs(ctx, q, rebind(dialect, "SELECT target_id FROM note_links WHERE note_id = ? ORDER BY target_id"), id)
	if err != nil {
		return nil, err
	}
	b.list = !slices.Equal(listed, slices.Sorted(slices.Values(linkTargets(b.md))))
	return b, nil
}

// rewriteBody writes one body again if need be, and the same text wherever it stands in
// the note's history: in the old words, one that is put back would change a text that
// nobody has touched since. Nobody did it, so the log and the history name nobody. The
// note keeps its time, and the body the clock it had but for one count, so that every
// edit made after the one it is from still wins. The document is only read.
func (s *Service) rewriteBody(ctx context.Context, id string) (bool, error) {
	d := s.st.DB()
	// Most need nothing, and hold up nobody who writes meanwhile.
	b, err := s.bodyNow(ctx, d, id)
	if err != nil || !b.differs && !b.list {
		return false, err
	}
	notebookID := b.row.notebookID
	since, err := s.st.GetChangeSeq(ctx, notebookID)
	if err != nil {
		return false, err
	}
	written, moved := false, false
	err = s.inNotebook(ctx, notebookID, func(q store.Queries, tx *sql.Tx) error {
		written, moved = false, false
		b, err := s.bodyNow(ctx, tx, id)
		if err != nil || !b.differs && !b.list {
			return err
		}
		if moved = b.row.notebookID != notebookID; moved {
			return nil
		}
		if b.list {
			if err := indexLinks(ctx, tx, d.Dialect, notebookID, id, b.md, false); err != nil {
				return err
			}
		}
		if !b.differs {
			return nil
		}
		e := entities["note"]
		in, err := scopeOf(ctx, tx, d.Dialect, e, b.row)
		if err != nil {
			return err
		}
		before, _ := b.row.values["body"].(string)
		if err := s.followKeepingTime(ctx, q, tx, "", notebookID, e, id, b.row.clocks["body"], map[string]any{"body": b.md}, in, s.now()); err != nil {
			return err
		}
		written = true
		return rewriteVersions(ctx, tx, d.Dialect, id, before, b.md)
	})
	switch {
	case err != nil:
		return false, err
	case moved:
		return s.rewriteBody(ctx, id)
	case !written:
		return false, nil
	}
	return true, s.changed(ctx, notebookID, since)
}

// rewriteVersions puts a text in the place of an older wording of it in a note's
// history. What the older one left out may have come between two versions that read the
// same, and is in both now: rather that than lost by putting one of them back. An empty
// one says nothing of what it was, but for the newest, which is the note as it is.
func rewriteVersions(ctx context.Context, tx *sql.Tx, dialect db.Dialect, id, before, md string) error {
	const of = "note_id = ? AND event = ''"
	query, args := "UPDATE note_versions SET body = ? WHERE body = ? AND "+of, []any{md, before, id}
	if before == "" {
		query, args = query+" AND id = (SELECT id FROM note_versions WHERE "+of+" ORDER BY updated_at DESC, id DESC LIMIT 1)", append(args, id)
	}
	_, err := tx.ExecContext(ctx, rebind(dialect, query), args...)
	return err
}
