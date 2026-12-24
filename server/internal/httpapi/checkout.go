package httpapi

import (
	"context"
	"encoding/json"
	"io"
	"net/http"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/httpapi/api"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// Checking a file out and in: while someone has a file, nobody else adds a
// version of it. Both are one write of its checked_out_by through the merge,
// which decides who may; the row's own PATCH does the same.

// CheckOutFile checks a file out in the caller's name. A file they have
// checked out already stays as it is.
func (h *handlers) CheckOutFile(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, fileID api.FileId) {
	a := h.apiUser(w, r, true)
	if a == nil {
		return
	}
	rec, err := h.liveFile(r.Context(), a.User.ID, notebookID, fileID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	if holder, _ := rec.Fields["checked_out_by"].(string); holder != a.ActorID() {
		// The server sets checked_out_at, and refuses a check-out someone
		// else holds, naming them.
		if rec, err = h.setHolder(r.Context(), a.User.ID, notebookID, fileID, new(a.ActorID())); err != nil {
			h.fail(w, r, err)
			return
		}
	}
	h.writeHeld(w, r, a.User.ID, notebookID, rec)
}

// CheckInFile ends the caller's check-out of a file, or with release
// someone else's. A file nobody has checked out stays as it is.
func (h *handlers) CheckInFile(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, fileID api.FileId) {
	a := h.apiUser(w, r, true)
	if a == nil {
		return
	}
	// The body may be left out, as nothing in it is needed.
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 4<<10))
	var body api.CheckInFileJSONBody
	if err != nil || len(raw) > 0 && json.Unmarshal(raw, &body) != nil {
		writeError(w, http.StatusBadRequest, "invalid", "The request body is not valid JSON for this endpoint.")
		return
	}
	rec, err := h.liveFile(r.Context(), a.User.ID, notebookID, fileID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	holder, _ := rec.Fields["checked_out_by"].(string)
	if holder != "" && holder != a.ActorID() && (body.Release == nil || !*body.Release) {
		// An owner or admin could end it with the same write, so they say
		// they mean to.
		who := "Someone else"
		if people, err := h.acc.PeopleWithin(r.Context(), a, notebookID); err == nil {
			for _, p := range people {
				if p.ID == holder {
					who = p.Name
				}
			}
		}
		h.fail(w, r, &apperr.Error{Kind: apperr.Conflict, Code: syncer.CheckedOutCode, Field: "release",
			Message: who + " has this file checked out, so only they can check it in. An owner or admin may release it with release true; they are told."})
		return
	}
	if holder != "" {
		if rec, err = h.setHolder(r.Context(), a.User.ID, notebookID, fileID, nil); err != nil {
			h.fail(w, r, err)
			return
		}
	}
	h.writeHeld(w, r, a.User.ID, notebookID, rec)
}

// liveFile is a file the caller can see, which must not be in the trash.
func (h *handlers) liveFile(ctx context.Context, userID, notebookID, fileID string) (*syncer.Record, error) {
	rec, err := h.sync.Get(ctx, userID, notebookID, "file", fileID)
	if err != nil {
		return nil, err
	}
	if rec.Fields["deleted_at"] != nil {
		return nil, apperr.New(apperr.Invalid, "That file is in the trash. Bring it back first.")
	}
	return rec, nil
}

// setHolder writes who has a file checked out, nil for nobody.
func (h *handlers) setHolder(ctx context.Context, userID, notebookID, fileID string, holder *string) (*syncer.Record, error) {
	raw, err := json.Marshal(holder)
	if err != nil {
		return nil, err
	}
	rec, _, err := h.sync.Write(ctx, userID, notebookID, syncer.Write{
		Entity: "file", ID: fileID, Mode: syncer.Update, Fields: map[string]json.RawMessage{"checked_out_by": raw},
	})
	return rec, err
}

// writeHeld answers with a file and the version it shows, its newest one
// not deleted.
func (h *handlers) writeHeld(w http.ResponseWriter, r *http.Request, userID, notebookID string, file *syncer.Record) {
	out := map[string]any{"file": rowJSON(file)}
	newest := int64(0)
	q := syncer.Query{Filters: map[string]string{"file_id": file.ID}, Limit: syncer.MaxLimit}
	for {
		page, err := h.sync.List(r.Context(), userID, notebookID, "file_version", q)
		if err != nil {
			h.fail(w, r, err)
			return
		}
		for i := range page.Rows {
			if n, _ := page.Rows[i].Fields["number"].(int64); n > newest {
				newest, out["version"] = n, rowJSON(&page.Rows[i])
			}
		}
		if page.Next == "" {
			break
		}
		q.After = page.Next
	}
	writeJSON(w, http.StatusOK, out)
}
