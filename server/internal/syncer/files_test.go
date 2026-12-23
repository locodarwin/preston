package syncer_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// fileOf takes an upload's answer and gives its file's and version's IDs.
func fileOf(t *testing.T) func(*syncer.Upload, error) (string, string) {
	return func(up *syncer.Upload, err error) (string, string) {
		t.Helper()
		must(t, err)
		return up.File.ID, up.Version.ID
	}
}

func TestFiles(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		f := fill(t, d)
		owner, guest := f.users["owner"], f.users["guest"]
		none := syncer.Limits{}

		// A dropped folder's file: its folder is made, and found again by
		// its name in any case.
		logo, _ := fileOf(t)(f.svc.CreateFile(ctx, owner, f.ws, syncer.NewFile{Dirs: []string{"Brand"}, Name: "logo.svg", Mime: "image/svg+xml", StorageKey: "k1", Size: 100}, none))
		dark, _ := fileOf(t)(f.svc.CreateFile(ctx, owner, f.ws, syncer.NewFile{Dirs: []string{"brand"}, Name: "logo-dark.png", Mime: "image/png", StorageKey: "k2", Size: 50}, none))
		plan, planV1 := fileOf(t)(f.svc.CreateFile(ctx, owner, f.ws, syncer.NewFile{SubnotebookID: f.shared, Name: "Plan.docx", Mime: "application/octet-stream", StorageKey: "k3", Size: 30}, none))
		rows := rowsOf(t, f, owner, f.ws)
		if n := counts(rows)["folder"]; n != 1 {
			t.Fatalf("%d folders made, want 1 (Brand, found again)", n)
		}
		var brand string
		for _, r := range rows {
			if r.Entity == "file" && (r.ID == logo || r.ID == dark) {
				if brand == "" {
					brand, _ = r.Fields["folder_id"].(string)
				}
				if r.Fields["folder_id"] != brand || brand == "" {
					t.Fatalf("file %v is not in Brand", r.Fields)
				}
			}
		}

		// A new version is the next number; what Files hold counts every one.
		up, err := f.svc.AddFileVersion(ctx, owner, f.ws, plan, "application/octet-stream", "k4", 70, none, false)
		must(t, err)
		if up.Version.Fields["number"] != int64(2) {
			t.Fatalf("second version is number %v", up.Version.Fields["number"])
		}
		if used, err := f.svc.AllFilesUsed(ctx, f.ws); err != nil || used != 250 {
			t.Fatalf("FilesUsed = %d, %v; want 250", used, err)
		}

		// Guests see the files of the subnotebooks shared with them, never
		// Notebook Files, and add files only there.
		got := counts(rowsOf(t, f, guest, f.ws))
		if got["folder"] != 0 || got["file"] != 1 || got["file_version"] != 2 {
			t.Fatalf("a guest sees %v", got)
		}
		if err := f.svc.CanAddFile(ctx, guest, f.ws, "", ""); apperr.KindOf(err) != apperr.Forbidden {
			t.Fatalf("a guest adding to Notebook Files: %v", err)
		}
		must(t, f.svc.CanAddFile(ctx, guest, f.ws, f.shared, ""))
		if err := f.svc.CanAddFile(ctx, guest, f.ws, f.private, ""); apperr.KindOf(err) != apperr.NotFound {
			t.Fatalf("a guest adding to a subnotebook not theirs: %v", err)
		}
		if _, _, err := f.svc.FileVersion(ctx, guest, f.ws, planV1); err != nil {
			t.Fatalf("a guest reading their subnotebook's file: %v", err)
		}

		// Limits: past the notebook's, nothing is made.
		_, err = f.svc.CreateFile(ctx, owner, f.ws, syncer.NewFile{Name: "big.bin", Mime: "application/octet-stream", StorageKey: "k5", Size: 51}, syncer.Limits{Notebook: 300})
		if !errors.Is(err, syncer.ErrOverLimit) {
			t.Fatalf("past the limit: %v", err)
		}
		_, err = f.svc.CreateFile(ctx, owner, f.ws, syncer.NewFile{Dirs: []string{"New"}, Name: "big.bin", Mime: "application/octet-stream", StorageKey: "k5", Size: 51}, syncer.Limits{Notebook: 300})
		if !errors.Is(err, syncer.ErrOverLimit) || counts(rowsOf(t, f, owner, f.ws))["folder"] != 1 {
			t.Fatalf("a refused upload left a folder behind, or: %v", err)
		}
		must(t, f.svc.SetFileLimits(ctx, syncer.Limits{Notebook: 1 << 20, File: 0}))
		if l, err := f.svc.FileLimits(ctx); err != nil || l.Notebook != 1<<20 || l.File != 0 {
			t.Fatalf("FileLimits = %+v, %v", l, err)
		}

		h := hlcAt(time.Now(), "f")
		// Files are made by uploads alone.
		wantStatus(t, f.push("owner", op("file", uuid.NewString(), h, map[string]any{"name": "x", "uploaded_by": owner}))[0], "rejected")
		// A folder never goes inside itself; a file stays in its folder's
		// subnotebook, and a new folder whose parent is in another's is at the top.
		a, b := uuid.NewString(), uuid.NewString()
		wantStatus(t, f.push("owner", op("folder", a, h, map[string]any{"name": "A", "made_by": owner}))[0], "applied")
		wantStatus(t, f.push("owner", op("folder", b, h, map[string]any{"name": "B", "parent_id": a, "made_by": owner}))[0], "applied")
		wantStatus(t, f.push("owner", op("folder", a, hlcAt(time.Now().Add(time.Second), "f"), map[string]any{"parent_id": b}))[0], "rejected")
		stray := uuid.NewString()
		wantStatus(t, f.push("owner", op("folder", stray, h, map[string]any{"name": "C", "parent_id": a, "subnotebook_id": f.shared, "made_by": owner}))[0], "applied")
		if got := f.rowFields("folder", stray); got["parent_id"] != nil || got["subnotebook_id"] != f.shared {
			t.Fatalf("a folder made in another subnotebook's: %v", got)
		}
		wantStatus(t, f.push("owner", op("file", plan, hlcAt(time.Now().Add(time.Second), "f"), map[string]any{"folder_id": brand}))[0], "rejected")
		wantStatus(t, f.push("owner", op("folder", uuid.NewString(), h, map[string]any{"name": "a/b", "made_by": owner}))[0], "rejected")
		// Moving a file to Notebook Files and its folder is one write;
		// the guest loses it.
		wantStatus(t, f.push("owner", op("file", plan, hlcAt(time.Now().Add(2*time.Second), "f"), map[string]any{"subnotebook_id": nil, "folder_id": brand}))[0], "applied")
		if _, _, err := f.svc.FileVersion(ctx, guest, f.ws, planV1); apperr.KindOf(err) != apperr.NotFound {
			t.Fatalf("a guest reading a file moved out of their subnotebook: %v", err)
		}
		// A guest's move out of their subnotebook is refused.
		wantStatus(t, f.push("owner", op("file", plan, hlcAt(time.Now().Add(3*time.Second), "f"), map[string]any{"subnotebook_id": f.shared, "folder_id": nil}))[0], "applied")
		wantStatus(t, f.push("guest", op("file", plan, hlcAt(time.Now().Add(4*time.Second), "g"), map[string]any{"subnotebook_id": nil}))[0], "rejected")

		// A note links to a file by the pair; the trash holds a deleted file;
		// a deleted version's bytes are not served.
		wantStatus(t, f.push("guest", op("note_file", syncer.PairID(f.note, plan), h, map[string]any{"note_id": f.note, "file_id": plan, "added_by": guest}))[0], "applied")
		wantStatus(t, f.push("guest", op("note_file", uuid.NewString(), h, map[string]any{"note_id": f.note, "file_id": plan, "added_by": guest}))[0], "rejected")
		wantStatus(t, f.push("owner", op("file_version", planV1, hlcAt(time.Now().Add(5*time.Second), "f"), map[string]any{"deleted_at": time.Now().UTC().Format(time.RFC3339Nano)}))[0], "applied")
		if _, _, err := f.svc.FileVersion(ctx, owner, f.ws, planV1); apperr.KindOf(err) != apperr.NotFound {
			t.Fatalf("a deleted version: %v", err)
		}
		if used, _ := f.svc.AllFilesUsed(ctx, f.ws); used != 220 {
			t.Fatalf("FilesUsed after deleting a version = %d, want 220", used)
		}
		wantStatus(t, f.push("owner", op("file", logo, hlcAt(time.Now().Add(5*time.Second), "f"), map[string]any{"deleted_at": time.Now().UTC().Format(time.RFC3339Nano)}))[0], "applied")
		trash, err := f.svc.Trash(ctx, owner, f.ws)
		must(t, err)
		if len(titled(trash, "file", "name", "logo.svg")) != 1 {
			t.Fatalf("the trash holds %v", trash)
		}

		keys, err := f.svc.StorageKeys(ctx)
		must(t, err)
		for _, k := range []string{"k1", "k2", "k3", "k4"} {
			if !keys[k] {
				t.Fatalf("storage key %s would be swept", k)
			}
		}
	})
}
