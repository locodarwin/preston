package syncer_test

import (
	"context"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// A page's files are found by their ID alone, which someone who saw the
// address knows: another library's answers as one that is not there, a
// guest's project decides what they get, and an ID in use is not taken.
func TestAPagesFileIsItsLibrarysOwn(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w, elsewhere := newWorld(t, d), newWorld(t, d)
		owner := w.users["owner"]
		project := w.project("House")
		main := topPage(project)
		wantStatus(t, w.push("owner", op("page", main, later(0), newPage(project, nil, "")))[0], "applied")
		id := uuid.NewString()
		file := syncer.NewAttachment{ID: id, PageID: main, Filename: "plan.pdf", Mime: "application/pdf", StorageKey: "k", Size: 1}
		_, err := w.svc.CreateAttachment(ctx, owner, w.ws, file)
		must(t, err)

		got, err := w.svc.Attachment(ctx, owner, w.ws, id)
		must(t, err)
		if got.Entity != "page_attachment" || got.Fields["filename"] != "plan.pdf" {
			t.Fatalf("the page's file = %+v", got)
		}
		if _, err := elsewhere.svc.Attachment(ctx, elsewhere.users["owner"], elsewhere.ws, id); apperr.KindOf(err) != apperr.NotFound {
			t.Fatalf("another library's page file = %v, want not found", err)
		}
		if _, err := w.svc.Attachment(ctx, w.users["guest"], w.ws, id); apperr.KindOf(err) != apperr.NotFound {
			t.Fatalf("a guest without the project = %v, want not found", err)
		}
		w.share(project, true)
		if _, err := w.svc.Attachment(ctx, w.users["guest"], w.ws, id); err != nil {
			t.Fatalf("a guest with the project: %v", err)
		}

		// Another library cannot take the ID for a file of its own.
		there := topPage(elsewhere.ws)
		wantStatus(t, elsewhere.push("owner", op("page", there, later(0), newPage(elsewhere.membersProject(), nil, "")))[0], "applied")
		file.PageID, file.Filename = there, "squat.pdf"
		if _, err := elsewhere.svc.CreateAttachment(ctx, elsewhere.users["owner"], elsewhere.ws, file); err == nil {
			t.Fatal("another library took the ID of this one's file")
		}
		if got, err := w.svc.Attachment(ctx, owner, w.ws, id); err != nil || got.Fields["filename"] != "plan.pdf" {
			t.Fatalf("after another library tried its ID: %+v, %v", got, err)
		}
	})
}

// A page that comes before its picture is made without it, and so is a
// picture field: the device takes that, and sets each once the file is there.
// Setting it alone before then is refused, and so is a file of another page.
func TestAPageComesBeforeItsPicture(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		p := w.project("House")
		page, other, picture := uuid.NewString(), uuid.NewString(), uuid.NewString()
		field := syncer.PageFieldID(page, "map")
		if got := w.takes("member", op("page", page, later(0), merge(newPage(p, nil, "Korrin"), map[string]any{"picture_id": picture}))); got["picture_id"] != nil || got["title"] != "Korrin" {
			t.Errorf("the device has the page as %v", got)
		}
		if got := w.takes("member", op("page_field", field, later(0), fieldOn(page, "map", "Map", "picture", picture))); got["value"] != "" {
			t.Errorf("the device has the field as %v", got)
		}
		w.all("member", op("page", other, later(0), newPage(p, nil, "Tides")))
		wantRefused(t, "a picture not there yet", w.push("member", op("page", page, later(1), map[string]any{"picture_id": picture}))[0], "does not exist")
		file := syncer.NewAttachment{ID: picture, PageID: page, Filename: "k.png", Mime: "image/png", StorageKey: "k", Size: 1}
		_, err := w.svc.CreateAttachment(context.Background(), w.users["member"], w.ws, file)
		must(t, err)
		// Its row made twice, as by two uploads at once, stays the first's.
		file.StorageKey, file.Filename = "k2", "k2.png"
		row, err := w.svc.CreateAttachment(context.Background(), w.users["member"], w.ws, file)
		must(t, err)
		if row.Fields["storage_key"] != "k" || row.Fields["filename"] != "k.png" {
			t.Errorf("made again it is %v", row.Fields)
		}
		file.PageID = other
		_, err = w.svc.CreateAttachment(context.Background(), w.users["member"], w.ws, file)
		wantKind(t, err, apperr.Conflict)
		w.all("member", op("page", page, later(2), map[string]any{"picture_id": picture}), op("page_field", field, later(2), map[string]any{"value": picture}))
		if w.rowFields("page", page)["picture_id"] != picture || w.rowFields("page_field", field)["value"] != picture {
			t.Errorf("after the upload: %v, %v", w.rowFields("page", page), w.rowFields("page_field", field))
		}
		wantRefused(t, "another page's file", w.push("member", op("page", other, later(3), map[string]any{"picture_id": picture}))[0], "one of its own files")
	})
}
