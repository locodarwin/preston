package syncer_test

import (
	"context"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// A rename rewrites the links in documents someone else is typing in at the
// same moment: neither waits on the other for good (on Postgres, where
// pushes run side by side), and both land.
func TestARenameAndTypingInWhatLinksToItAtOnce(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		now := time.Now()
		project := w.project("Garden")
		target := uuid.NewString()
		wantStatus(t, w.push("owner", op("section", target, hlcAt(now, "a"), newSection(project, "Title 0")))[0], "applied")
		var holders []string
		for i := range 4 {
			id := uuid.NewString()
			holders = append(holders, id)
			w.push("owner",
				op("section", id, hlcAt(now, "a"), newSection(project, "Holder")),
				op("section_update", uuid.NewString(), hlcAt(now, "a"), sectionRow(id, edit(t, uint64(100+i), "See [Title 0](/?section="+target+").")))) //nolint:gosec // small
		}
		const rounds = 25
		var wg sync.WaitGroup
		errs := make(chan error, rounds*(len(holders)+1))
		try := func(role string, o syncer.Op) {
			res, _, err := w.svc.Push(ctx, w.users[role], w.ws, []syncer.Op{o})
			if err == nil && res[0].Status != "applied" {
				err = fmt.Errorf("%s: %s", o.Entity, res[0].Message)
			}
			errs <- err
		}
		wg.Go(func() {
			for i := range rounds {
				try("owner", op("section", target, hlcAt(now.Add(time.Duration(i+1)*time.Millisecond), "a"), map[string]any{"title": fmt.Sprintf("Title %d", i+1)}))
			}
		})
		for n, id := range holders {
			wg.Go(func() {
				for i := range rounds {
					try("member", op("section_update", uuid.NewString(), hlcAt(now.Add(time.Duration(i+1)*time.Millisecond), "b"),
						sectionRow(id, edit(t, uint64(1000+n*rounds+i), fmt.Sprintf("Line %d.", i))))) //nolint:gosec // small
				}
			})
		}
		wg.Wait()
		close(errs)
		for err := range errs {
			if err != nil {
				t.Error(err)
			}
		}
	})
}
