package httpapi

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// heldRows asks what became of rows, and gives the answer as it was sent too.
func heldRows(t *testing.T, c *client, ws, epoch string, seq int64, rows []syncer.HeldRow) (syncer.Held, string) {
	t.Helper()
	resp, body := c.do("POST", "/notebooks/"+ws+"/sync/held", map[string]any{"epoch": epoch, "seq": seq, "rows": rows})
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != 200 {
		t.Fatalf("held = %d %s", resp.StatusCode, raw)
	}
	var out syncer.Held
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out, string(raw)
}

// rowsOf are the rows someone is sent, as a device that has them names them.
func rowsOf(c *client, ws string) map[string]syncer.HeldRow {
	c.t.Helper()
	_, snap := c.do("GET", "/notebooks/"+ws+"/sync/bootstrap?"+syncQ, nil)
	out := map[string]syncer.HeldRow{}
	for _, x := range snap["rows"].([]any) {
		r := x.(map[string]any)
		h := syncer.HeldRow{Entity: r["entity"].(string), ID: r["id"].(string)}
		for _, clock := range r["clocks"].(map[string]any) {
			if !slices.Contains(h.Clocks, clock.(string)) {
				h.Clocks = append(h.Clocks, clock.(string))
			}
		}
		out[h.ID] = h
	}
	return out
}

func TestHeldRows(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		b := newSecrets(t, d)
		sent := rowsOf(b.author, b.ws)
		everything := make([]syncer.HeldRow, 0, len(sent))
		for _, h := range sent {
			everything = append(everything, h)
		}

		closed := 0
		for who, c := range b.people {
			if who == "outsider" {
				continue
			}
			got, _ := heldRows(t, c, b.ws, "", 0, everything)
			if got.Notebook != syncer.HeldOpen || got.Behind || got.Members != slices.Contains([]string{"notebook owner", "notebook admin", "member", "member who edits"}, who) {
				t.Errorf("%s: %+v", who, got)
			}
			// Closed is just what of the author's rows they are not sent.
			theirs := rowsOf(c, b.ws)
			for id, h := range sent {
				_, sees := theirs[id]
				if slices.Contains(got.Closed, id) == sees {
					t.Errorf("%s: %s closed = %v, and they are sent it = %v", who, h.Entity, !sees, sees)
				}
				if !sees {
					closed++
				}
			}
			// An ID that they were never sent, or a clock made up, tells nothing.
			for _, x := range b.list {
				for name, id := range x.rows {
					if _, sees := theirs[id]; sees {
						continue
					}
					random := uuid.NewString()
					for _, clocks := range [][]string{{}, {"1790000000000-0000-server"}} {
						_, one := heldRows(t, c, b.ws, "", 0, []syncer.HeldRow{{Entity: name, ID: id, Clocks: clocks}})
						_, none := heldRows(t, c, b.ws, "", 0, []syncer.HeldRow{{Entity: name, ID: random, Clocks: clocks}})
						if one != none {
							t.Errorf("%s, %s of %s: %s; for one that never was: %s", who, name, x.name, one, none)
						}
					}
				}
			}
		}
		if closed < 50 {
			t.Errorf("only %d hidden rows were asked about", closed)
		}

		// Someone who is not in the notebook.
		out := b.people["outsider"]
		bare := slices.Clone(everything)
		for i := range bare {
			bare[i].Clocks = []string{"1790000000000-0000-server"}
		}
		_, one := heldRows(t, out, b.ws, "", 0, bare)
		_, none := heldRows(t, out, uuid.NewString(), "", 0, bare)
		if one != none || !strings.Contains(one, `"notebook":"unknown"`) {
			t.Errorf("a stranger is told %s; of a notebook that never was: %s", one, none)
		}
		if got, raw := heldRows(t, out, b.ws, "", 0, everything); got.Notebook != syncer.HeldClosed || len(got.Closed) > 0 {
			t.Errorf("someone who had rows of the notebook is told %s", raw)
		}

		// A row that is in another notebook now is hidden from who is not in that,
		// and not from who is.
		away := b.people["notebook owner"]
		_, list := away.doList("GET", "/notebooks")
		var other string
		for _, n := range list {
			if n["name"] == "Elsewhere" {
				other = n["id"].(string)
			}
		}
		there := away.note(other, "", "Over there")
		gone := []syncer.HeldRow{rowsOf(away, other)[there]}
		if got, raw := heldRows(t, away, b.ws, "", 0, gone); len(got.Closed) != 0 {
			t.Errorf("someone in both notebooks is told %s", raw)
		}
		if got, raw := heldRows(t, b.author, b.ws, "", 0, gone); len(got.Closed) != 1 {
			t.Errorf("someone in one of them is told %s", raw)
		}

		// Who was in it, and is taken out.
		mo := b.people["member"]
		had := rowsOf(mo, b.ws)
		if resp, body := away.do("DELETE", "/notebooks/"+b.ws+"/members/"+mo.userID(), nil); resp.StatusCode != 204 {
			t.Fatalf("taking them out = %d %v", resp.StatusCode, body)
		}
		if got, raw := heldRows(t, mo, b.ws, "", 0, []syncer.HeldRow{had[b.open["note"]]}); got.Notebook != syncer.HeldClosed {
			t.Errorf("someone taken out is told %s", raw)
		}
		if resp, _ := mo.do("POST", "/notebooks/"+b.ws+"/sync/held", map[string]any{"rows": make([]syncer.HeldRow, syncer.MaxHeld+1)}); resp.StatusCode != 422 && resp.StatusCode != 400 {
			t.Errorf("too many rows = %d", resp.StatusCode)
		}
	})
}

// A device whose copy was no newer than the backup lost nothing with the
// restore; what is not there was deleted before.
func TestHeldSaysWhoWasBehindTheBackup(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		s := newServerOn(t, d)
		c := s.browser(t)
		s.setup(t, c)
		ws := c.notebook(t, "Harbor Press")
		c.note(ws, "", "The harbor")
		_, snap := c.do("GET", "/notebooks/"+ws+"/sync/bootstrap?"+syncQ, nil)
		epoch, seq := snap["epoch"].(string), int64(snap["seq"].(float64))
		old := uuid.Must(uuid.NewV7()).String()
		is := func(what, ws, epoch string, seq int64, want bool) {
			t.Helper()
			if got, raw := heldRows(t, c, ws, epoch, seq, nil); got.Behind != want {
				t.Errorf("%s: %s", what, raw)
			}
		}
		since := func(epoch string, want time.Time) {
			t.Helper()
			got, raw := heldRows(t, c, ws, epoch, seq, nil)
			if want.IsZero() != (got.Since == nil) || got.Since != nil && !got.Since.Equal(want) {
				t.Errorf("since %s: %s", want, raw)
			}
		}
		is("no restore", ws, epoch, seq, false)
		since(epoch, time.Time{})

		st := store.New(d)
		later, earlier := time.Now().Add(time.Minute), time.Now().Add(-time.Hour)
		if err := st.NoteRestore(ctx, later); err != nil {
			t.Fatal(err)
		}
		since(epoch, later)
		second, _, _ := st.InstanceSetting(ctx, store.SyncEpochKey)
		if second == epoch {
			t.Fatal("the epoch is the same")
		}
		is("as far as the backup", ws, epoch, seq, true)
		is("further", ws, epoch, seq+1, false)
		is("an epoch nobody knows", ws, "other", seq, false)
		is("no epoch", ws, "", seq, false)
		is("the epoch there is now", ws, second, seq, false)
		is("a notebook older than the backup that is gone", old, epoch, 90, true)
		is("one with an ID that says no time", uuid.NewString(), epoch, 0, false)

		// A second restore, once more was written: a device from before the first
		// is judged by both.
		c.note(ws, "", "Kitchen")
		if err := st.NoteRestore(ctx, earlier); err != nil {
			t.Fatal(err)
		}
		since(epoch, earlier)
		since(second, earlier)
		since("other", time.Time{})
		is("behind both", ws, epoch, seq, true)
		is("ahead of the first", ws, epoch, seq+1, false)
		is("behind the second", ws, second, seq+1, true)
		is("a notebook newer than one of the backups", old, epoch, 0, false)
	})
}

// notebook makes a notebook and gives its ID.
func (c *client) notebook(t *testing.T, name string) string {
	t.Helper()
	resp, body := c.do("POST", "/notebooks", map[string]string{"name": name})
	if resp.StatusCode != 201 {
		t.Fatalf("a notebook = %d %v", resp.StatusCode, body)
	}
	return body["id"].(string)
}
