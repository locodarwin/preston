package syncer_test

import (
	"fmt"
	"sync"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// However many times one upload arrives at the same moment, one makes the
// rows and the rest find them.
func TestOneUploadSentManyTimesAtOnce(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		subnotebook := w.subnotebook("House")
		for range 10 {
			file, version := uuid.NewString(), uuid.NewString()
			const senders = 8
			var wg sync.WaitGroup
			ups, errs := make([]*syncer.Upload, senders), make([]error, senders)
			for i := range senders {
				wg.Go(func() {
					ups[i], errs[i] = w.svc.CreateFile(t.Context(), w.users["member"], w.ws, syncer.NewFile{
						SubnotebookID: subnotebook, Name: "Map.png", Mime: "image/png", StorageKey: fmt.Sprint("k", i), Size: 1, FileID: file, VersionID: version,
					}, syncer.Limits{})
				})
			}
			wg.Wait()
			for i := range senders {
				if errs[i] != nil {
					t.Fatalf("sender %d: %v", i, errs[i])
				}
				if ups[i].Version.Fields["storage_key"] != ups[0].Version.Fields["storage_key"] {
					t.Errorf("two versions: %v, %v", ups[i].Version.Fields, ups[0].Version.Fields)
				}
			}
			if n := w.count("file_versions", "id = ?", version); n != 1 {
				t.Errorf("%d versions", n)
			}
		}
	})
}
