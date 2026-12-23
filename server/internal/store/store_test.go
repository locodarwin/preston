package store_test

import (
	"context"
	"errors"
	"sync"
	"testing"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
)

func TestInstanceSettings(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		s := store.New(d)

		if _, ok, err := s.InstanceSetting(ctx, "greeting"); err != nil || ok {
			t.Fatalf("unset key: ok=%v err=%v", ok, err)
		}
		if err := s.SetInstanceSetting(ctx, "greeting", "hello"); err != nil {
			t.Fatal(err)
		}
		if err := s.SetInstanceSetting(ctx, "greeting", "hi"); err != nil {
			t.Fatal(err)
		}
		if v, ok, err := s.InstanceSetting(ctx, "greeting"); err != nil || !ok || v != "hi" {
			t.Fatalf("got %q ok=%v err=%v, want hi", v, ok, err)
		}
	})
}

func TestInitInstanceSettingKeepsFirstValue(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		s := store.New(d)

		// Racing initializers must all see the same winner.
		var wg sync.WaitGroup
		got := make([]string, 8)
		for i := range got {
			wg.Add(1)
			go func() {
				defer wg.Done()
				v, err := s.InitInstanceSetting(ctx, "instance_id", string(rune('a'+i)))
				if err != nil {
					t.Error(err)
				}
				got[i] = v
			}()
		}
		wg.Wait()
		for _, v := range got {
			if v != got[0] {
				t.Fatalf("initializers disagree: %v", got)
			}
		}
		if v, err := s.InitInstanceSetting(ctx, "instance_id", "late"); err != nil || v != got[0] {
			t.Errorf("late initializer got %q, want %q", v, got[0])
		}
	})
}

// Two transactions that each want the row the other holds: Postgres ends one
// of them, which is run again from the start and lands. Any other error
// stands, and the first time.
func TestADeadlockedTransactionIsRunAgain(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		s := store.New(d)
		for _, key := range []string{"a", "b"} {
			if err := s.SetInstanceSetting(ctx, key, "0"); err != nil {
				t.Fatal(err)
			}
		}
		var tries [2]int
		var met, done sync.WaitGroup
		met.Add(2)
		for i, keys := range [][]string{{"a", "b"}, {"b", "a"}} {
			done.Go(func() {
				err := s.InTx(ctx, func(q store.Queries) error {
					tries[i]++
					for n, key := range keys {
						if err := q.UpsertInstanceSetting(ctx, sqlitedb.UpsertInstanceSettingParams{Key: key, Value: keys[0], UpdatedAt: store.Now()}); err != nil {
							return err
						}
						if n == 0 && tries[i] == 1 && d.Dialect == db.Postgres {
							met.Done() // each holds one now
							met.Wait()
						}
					}
					return nil
				})
				if err != nil {
					t.Errorf("transaction %d: %v", i, err)
				}
			})
		}
		done.Wait()
		if n := tries[0] + tries[1]; d.Dialect == db.Postgres && n != 3 {
			t.Errorf("the two ran %d times, want one of them twice", n)
		}
		a, _, _ := s.InstanceSetting(ctx, "a")
		b, _, _ := s.InstanceSetting(ctx, "b")
		if a != b || a == "0" {
			t.Errorf("a is %q and b %q, want both from the last to land", a, b)
		}

		ran, wrong := 0, errors.New("no")
		if err := s.InTx(ctx, func(store.Queries) error { ran++; return wrong }); !errors.Is(err, wrong) || ran != 1 {
			t.Errorf("a transaction that fails by itself ran %d times: %v", ran, err)
		}
	})
}
