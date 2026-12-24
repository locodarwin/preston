package syncer_test

import (
	"bytes"
	"context"
	"errors"
	"io"
	"maps"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/files"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// breaks keeps files until it has kept so many.
type breaks struct {
	*files.Store
	after int
}

var errBroke = errors.New("the disk is full")

func (b *breaks) Save(r io.Reader, most int64) (string, int64, []byte, error) {
	if b.after--; b.after < 0 {
		return "", 0, nil, errBroke
	}
	return b.Store.Save(r, most)
}

// counted is how many of each thing an export says it has.
func counted(t *testing.T, zipped []byte) map[string]int {
	t.Helper()
	out := map[string]int{}
	for name, rows := range headOf(t, zipped).Rows {
		if len(rows) > 0 {
			out[name] = len(rows)
		}
	}
	for name, body := range unzipped(t, zipped) {
		if strings.HasPrefix(name, "preston/history/") {
			out["note_version"] += strings.Count(body, `"at":`)
		}
	}
	return out
}

// A notebook moves to another Preston, with another database, where the person goes by
// another name: all of it, once, however often the move stops and is begun again.
func TestANotebookMovesToAnotherPrestonWhole(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		e := withEverything(t, d)
		if _, err := d.ExecContext(ctx, "UPDATE users SET name = 'You' WHERE id = '"+e.users["owner"]+"'"); err != nil {
			t.Fatal(err)
		}
		if _, err := e.svc.NameNote(ctx, e.users["owner"], e.ws, e.loose, "Before the move"); err != nil {
			t.Fatal(err)
		}
		zipped := e.packed("owner", e.blobs, syncer.ExportOf{History: true})
		was, want := allOf(t, zipped), counted(t, zipped)

		blobs, err := files.New(t.TempDir())
		must(t, err)
		to := newWorld(t, dbtest.Open(t))
		into := syncer.ImportInto{Update: true, Mine: true}
		if _, err := to.svc.Import(ctx, to.users["owner"], to.ws, opened(t, zipped), into, &breaks{blobs, 2}); !errors.Is(err, errBroke) {
			t.Fatalf("a move that breaks off = %v", err)
		}
		if n := counted(t, to.packed("owner", blobs, syncer.ExportOf{})); n["note"] != 0 || n["subnotebook"] != 0 {
			t.Fatalf("a move that broke off left %v", n)
		}
		for round := 1; round <= 3; round++ {
			did := to.imports("owner", blobs, zipped, into)
			if !maps.Equal(did.Here, want) {
				t.Fatalf("round %d has %v, want %v", round, did.Here, want)
			}
			if round > 1 && (len(did.Made) > 0 || len(did.Changed) > 0) {
				t.Fatalf("round %d made %v and changed %v", round, did.Made, did.Changed)
			}
			is := allOf(t, to.packed("owner", blobs, syncer.ExportOf{History: true}))
			// Who they are there is their name there.
			for name, says := range is {
				is[name] = strings.ReplaceAll(says, "by: owner", "by: You")
			}
			sameTold(t, "after the move", was, is)
			if t.Failed() {
				return
			}
		}

		// What was written since the last time goes along the next.
		e.all("owner", op("note", uuid.NewString(), hlcAt(time.Now(), "phone"), merge(newNote(e.house, nil, "Gutters"), map[string]any{"sort_key": "a9"})))
		more := e.packed("owner", e.blobs, syncer.ExportOf{History: true})
		if bytes.Equal(more, zipped) {
			t.Fatal("nothing was written")
		}
		did := to.imports("owner", blobs, more, into)
		if did.Here["note"] != want["note"]+1 || len(did.Made) != 1 {
			t.Fatalf("a note more: %v, made %v", did.Here, did.Made)
		}
	})
}
