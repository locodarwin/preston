package syncer

// Pictures in a book's text. A project's files are for its owner and
// co-authors, but a picture in a scene is part of what everyone reads. A file
// whose version a section's text shows is marked in_text, which puts it with
// the text (scope.go).
//
// Only someone who sees a file can put it there: otherwise naming a file's ID
// in a scene would show it to whoever does. The mark stays when the picture
// leaves the text, whose readers have seen it; deleting the file takes it
// from them.

import (
	"context"
	"database/sql"
	"regexp"
	"time"

	"github.com/locodarwin/preston/server/internal/store"
)

// shownFile is the address of a file's version, as the app writes it for a
// picture (web/src/lib/files.ts).
var shownFile = regexp.MustCompile(`/api/v1/libraries/[A-Za-z0-9-]{1,64}/file-versions/([A-Za-z0-9-]{1,64})/file`)

// versionsIn are the file versions Markdown shows, each once.
func versionsIn(md string) []string {
	var out []string
	seen := map[string]bool{}
	for _, m := range shownFile.FindAllStringSubmatch(md, -1) {
		if !seen[m[1]] {
			seen[m[1]] = true
			out = append(out, m[1])
		}
	}
	return out
}

// showPictures marks the files that a section's text shows and did not before.
func (s *Service) showPictures(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, libraryID, projectID, before, body string, now time.Time) error {
	had := map[string]bool{}
	for _, id := range versionsIn(before) {
		had[id] = true
	}
	for _, id := range versionsIn(body) {
		if had[id] {
			continue
		}
		ver, err := loadRow(ctx, tx, s.st.DB().Dialect, entities["file_version"], id)
		if err != nil {
			return err
		}
		if !ver.exists || ver.libraryID != libraryID {
			continue // not here yet: showUploaded sees to it
		}
		if err := s.showFile(ctx, q, tx, v, libraryID, projectID, ver.values["file_id"].(string), now); err != nil {
			return err
		}
	}
	return nil
}

// showUploaded marks a file just uploaded whose version a section of its
// project shows already: the app puts a picture in the text at once and sends
// the file when it can.
func (s *Service) showUploaded(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, libraryID, projectID, fileID, versionID string, now time.Time) error {
	if projectID == "" {
		return nil
	}
	var n int
	if err := tx.QueryRowContext(ctx, rebind(s.st.DB().Dialect, "SELECT COUNT(*) FROM sections WHERE project_id = ? AND body LIKE ?"),
		projectID, "%/file-versions/"+versionID+"/file%").Scan(&n); err != nil || n == 0 {
		return err
	}
	if err := s.showFile(ctx, q, tx, v, libraryID, projectID, fileID, now); err != nil {
		return err
	}
	// So does a draft that was made before the file came.
	_, err := tx.ExecContext(ctx, rebind(s.st.DB().Dialect, `UPDATE draft_pictures SET shown = TRUE WHERE project_id = ? AND version_id = ? AND shown = FALSE
		AND EXISTS (SELECT 1 FROM files WHERE id = ? AND project_id = ? AND in_text = TRUE)`), projectID, versionID, fileID, projectID)
	return err
}

func (s *Service) showFile(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, libraryID, projectID, fileID string, now time.Time) error {
	d := s.st.DB()
	e := entities["file"]
	f, err := loadRow(ctx, tx, d.Dialect, e, fileID)
	if err != nil {
		return err
	}
	if !f.exists || f.values["project_id"] != projectID || f.values["in_text"] == true || !v.sees(ownScope(e, f)) {
		return nil
	}
	f.values["in_text"] = true
	in := ownScope(e, f)
	if err := s.follow(ctx, q, tx, v.userID, libraryID, e, fileID, serverHLC(now), map[string]any{"in_text": true}, in, now); err != nil {
		return err
	}
	// Whoever reads the text gets the file whole, which they had nothing of.
	if f, err = loadRow(ctx, tx, d.Dialect, e, fileID); err != nil {
		return err
	}
	if err := logWhole(ctx, q, v.userID, libraryID, e, f, in, now); err != nil {
		return err
	}
	versions, err := queryRows(ctx, tx, d.Dialect, entities["file_version"], " WHERE file_id = ? ORDER BY number", fileID)
	if err != nil {
		return err
	}
	for _, ver := range versions {
		if err := logWhole(ctx, q, v.userID, libraryID, entities["file_version"], ver, in, now); err != nil {
			return err
		}
	}
	return nil
}

// logWhole logs every field of a row, for people who come to see it.
func logWhole(ctx context.Context, q store.Queries, actor, libraryID string, e *entity, r *row, in scope, now time.Time) error {
	names := make([]string, len(e.fields))
	for i, f := range e.fields {
		names[i] = f.name
	}
	return logChange(ctx, q, actor, libraryID, e, r, names, in, now)
}

// leaveText takes the mark off a file that an op moves to another project,
// whose text does not show it.
func leaveText(e *entity, r *row, previous map[string]any, op Op, accepted, news *[]string) {
	if e.name == "file" && r.exists && r.values["in_text"] == true && previous["project_id"] != r.values["project_id"] {
		correct(r, previous, op, "in_text", false, accepted, news)
	}
}
