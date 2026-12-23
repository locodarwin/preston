package httpapi

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// The server's budgets, on a generated
// notebook of 5,000 notes: the API's 95th percentile under 50 ms, and the
// server's part of a first sync (the bootstrap) well inside the 2 s the
// whole first sync may take. They run when PRESTON_BUDGETS is set (`make
// budgets`, and CI on both databases), since they take a while. Shared
// CI runners hold them at a multiple of the budget (PRESTON_BUDGET_SCALE, as
// the browser's budgets do); `make budgets` holds them to the budget.
const (
	apiP95Budget    = 50 * time.Millisecond
	bootstrapBudget = time.Second
	budgetNotes     = 5000
	// Requests per kind, and how many are in flight at once.
	budgetRounds      = 200
	budgetConcurrency = 4
)

func TestBudgets(t *testing.T) {
	if os.Getenv("PRESTON_BUDGETS") == "" {
		t.Skip("set PRESTON_BUDGETS=1 to measure the server's budgets")
	}
	scale := 1.0
	if s := os.Getenv("PRESTON_BUDGET_SCALE"); s != "" {
		var err error
		if scale, err = strconv.ParseFloat(s, 64); err != nil || scale < 1 {
			t.Fatalf("PRESTON_BUDGET_SCALE %q: want a number of at least 1", s)
		}
	}
	apiP95Budget := time.Duration(float64(apiP95Budget) * scale)
	bootstrapBudget := time.Duration(float64(bootstrapBudget) * scale)
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newServerOn(t, d)
		owner := s.browser(t)
		s.setup(t, owner)
		_, made := owner.do("POST", "/notebooks", map[string]string{"name": "Workshop"})
		ws := made["id"].(string)
		t.Logf("made %d rows", fill(t, owner, ws))
		// A second notebook as large, so a query that scans every notebook's
		// rows rather than one's shows in the REST lists.
		_, made = owner.do("POST", "/notebooks", map[string]string{"name": "Another"})
		fill(t, owner, made["id"].(string))

		// The bootstrap, as the browser asks for it (gzip, which Go's
		// client asks for and undoes by itself).
		var snap struct {
			Seq   int64  `json:"seq"`
			Epoch string `json:"epoch"`
			Rows  []struct {
				Entity string         `json:"entity"`
				ID     string         `json:"id"`
				Fields map[string]any `json:"fields"`
			} `json:"rows"`
		}
		var times []time.Duration
		for range 5 {
			start := time.Now()
			resp, err := owner.http.Get(owner.base + "/notebooks/" + ws + "/sync/bootstrap?" + syncQ)
			if err != nil {
				t.Fatal(err)
			}
			if resp.StatusCode != 200 || !resp.Uncompressed {
				t.Fatalf("bootstrap = %d, compressed %v", resp.StatusCode, resp.Uncompressed)
			}
			if err := json.NewDecoder(resp.Body).Decode(&snap); err != nil {
				t.Fatal(err)
			}
			_ = resp.Body.Close()
			times = append(times, time.Since(start))
		}
		slices.Sort(times)
		boot := times[len(times)/2]
		size := bootstrapWireSize(t, owner, ws)
		t.Logf("bootstrap: %d rows, median %v (of %v), %.1f MB as JSON, %.2f MB gzipped",
			len(snap.Rows), boot.Round(time.Millisecond), times, float64(jsonSize(t, owner, ws))/1e6, float64(size)/1e6)
		if boot > bootstrapBudget {
			t.Errorf("bootstrap took %v, budget %v", boot, bootstrapBudget)
		}

		var notes []string
		for _, r := range snap.Rows {
			if r.Entity == "note" {
				notes = append(notes, r.ID)
			}
		}
		seq := snap.Seq
		node := uuid.NewString()[:8]
		var mu sync.Mutex
		clock := time.Now().UnixMilli()
		hlc := func() string {
			mu.Lock()
			defer mu.Unlock()
			clock = max(clock+1, time.Now().UnixMilli())
			return fmt.Sprintf("%013d-%04x-%s", clock, 0, node)
		}

		// The requests an open app makes, each budgetRounds times.
		kinds := []struct {
			name string
			do   func(i int) (int, string)
		}{
			{"auth state", func(int) (int, string) { return owner.get("/auth/state") }},
			{"notebooks", func(int) (int, string) { return owner.get("/notebooks") }},
			{"members", func(int) (int, string) { return owner.get("/notebooks/" + ws + "/members") }},
			{"pull, nothing new", func(int) (int, string) {
				return owner.get(fmt.Sprintf("/notebooks/%s/sync/changes?"+syncQ+"&after=%d&epoch=%s", ws, seq, snap.Epoch))
			}},
			{"pull, a few changes", func(int) (int, string) {
				return owner.get(fmt.Sprintf("/notebooks/%s/sync/changes?"+syncQ+"&after=%d&epoch=%s", ws, seq-20, snap.Epoch))
			}},
			{"push, 1 to 5 ops", func(i int) (int, string) {
				var ops []syncer.Op
				for j := range 1 + i%5 {
					note := notes[(i*7+j)%len(notes)]
					ops = append(ops, syncer.Op{OpID: uuid.NewString(), Entity: "note", ID: note, HLC: hlc(),
						Fields: map[string]json.RawMessage{"title": json.RawMessage(fmt.Sprintf("%q", fmt.Sprintf("Edited %d.%d", i, j)))}})
				}
				return owner.send("POST", "/notebooks/"+ws+"/sync/push", map[string]any{"schema": syncer.Schema, "ops": ops})
			}},
			{"note versions", func(i int) (int, string) {
				return owner.get("/notebooks/" + ws + "/notes/" + notes[i%len(notes)] + "/versions")
			}},
			{"notifications", func(int) (int, string) { return owner.get("/me/notifications") }},
			// The REST endpoints a script calls.
			{"REST list notes", func(i int) (int, string) {
				return owner.get(fmt.Sprintf("/notebooks/%s/notes?limit=100&after=%s", ws, notes[i%len(notes)]))
			}},
			{"REST get note", func(i int) (int, string) {
				return owner.get("/notebooks/" + ws + "/notes/" + notes[(i*13)%len(notes)])
			}},
			{"REST patch note", func(i int) (int, string) {
				return owner.send("PATCH", "/notebooks/"+ws+"/notes/"+notes[(i*17)%len(notes)], map[string]any{"title": fmt.Sprintf("Patched %d", i)})
			}},
			{"REST move a note", func(i int) (int, string) {
				id := notes[(i*19)%len(notes)]
				return owner.send("POST", "/notebooks/"+ws+"/note-moves", map[string]any{"note_ids": []string{id}})
			}},
			{"trash", func(int) (int, string) { return owner.get("/notebooks/" + ws + "/trash") }},
		}
		var all []time.Duration
		for _, k := range kinds {
			got := make([]time.Duration, budgetRounds)
			next := make(chan int)
			var wg sync.WaitGroup
			var failed sync.Once
			for range budgetConcurrency {
				wg.Go(func() {
					for i := range next {
						start := time.Now()
						code, body := k.do(i)
						got[i] = time.Since(start)
						if code != 200 {
							failed.Do(func() { t.Errorf("%s = %d %s", k.name, code, body) })
						}
					}
				})
			}
			for i := range budgetRounds {
				next <- i
			}
			close(next)
			wg.Wait()
			p := p95(got)
			t.Logf("%-20s p50 %6.2f ms  p95 %6.2f ms", k.name, ms(p50(got)), ms(p))
			if p > apiP95Budget {
				t.Errorf("%s: p95 %v, budget %v", k.name, p, apiP95Budget)
			}
			all = append(all, got...)
		}
		p := p95(all)
		t.Logf("%-20s p50 %6.2f ms  p95 %6.2f ms", "all", ms(p50(all)), ms(p))
		if p > apiP95Budget {
			t.Errorf("API p95 %v, budget %v", p, apiP95Budget)
		}
	})
}

// fill gives a notebook subnotebooks of 20 notes with 5 under each, budgetNotes in all,
// every fourth lot in the caller's Unfiled, as devices push them; it returns how
// many rows it made.
func fill(t *testing.T, c *client, ws string) int {
	t.Helper()
	var ops []map[string]any
	rows := 0
	flush := func() {
		c.push(ws, ops...)
		ops = nil
	}
	add := func(entity string, fields map[string]any) string {
		if len(ops) == 200 {
			flush()
		}
		id := uuid.NewString()
		ops = append(ops, op("fill", entity, id, fields))
		rows++
		return id
	}
	key := func(i int) string { return fmt.Sprintf("a%c%cV", 'A'+i/26, 'A'+i%26) }
	body := strings.Repeat("The rain does not stop, and nobody says why. ", 5)
	for made, n := 0, 0; made < budgetNotes; n++ {
		var subnotebook, unfiled any = nil, c.userID()
		if n%4 != 3 {
			subnotebook, unfiled = add("subnotebook", map[string]any{"name": fmt.Sprintf("Subnotebook %d", n), "sort_key": key(n)}), nil
		}
		note := func(parent any, title string, i int) string {
			made++
			return add("note", map[string]any{"subnotebook_id": subnotebook, "unfiled_by": unfiled, "parent_id": parent, "created_by": c.userID(),
				"title": title, "body": body, "sort_key": key(i)})
		}
		for i := 0; i < 20 && made < budgetNotes; i++ {
			top := note(nil, fmt.Sprintf("Note %d", i+1), i)
			for k := 0; k < 5 && made < budgetNotes; k++ {
				note(top, fmt.Sprintf("Note %d.%d", i+1, k+1), k)
			}
		}
	}
	flush()
	return rows
}

// get and send make one request and return its status and, when it
// failed, its body.
func (c *client) get(path string) (int, string) { return c.send("GET", path, nil) }

func (c *client) send(method, path string, body any) (int, string) {
	var r io.Reader
	if body != nil {
		raw, _ := json.Marshal(body)
		r = strings.NewReader(string(raw))
	}
	req, _ := http.NewRequest(method, c.base+path, r)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", c.origin)
	resp, err := c.http.Do(req)
	if err != nil {
		return 0, err.Error()
	}
	defer func() { _ = resp.Body.Close() }()
	raw, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != 200 {
		return resp.StatusCode, string(raw)
	}
	return 200, ""
}

// bootstrapWireSize is the bootstrap's size as sent to a browser.
func bootstrapWireSize(t *testing.T, c *client, ws string) int64 {
	return rawBootstrap(t, c, ws, "gzip")
}

// jsonSize is the bootstrap's size uncompressed.
func jsonSize(t *testing.T, c *client, ws string) int64 {
	return rawBootstrap(t, c, ws, "identity")
}

func rawBootstrap(t *testing.T, c *client, ws, encoding string) int64 {
	t.Helper()
	req, _ := http.NewRequest("GET", c.base+"/notebooks/"+ws+"/sync/bootstrap?"+syncQ, nil)
	req.Header.Set("Accept-Encoding", encoding)
	resp, err := c.http.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	n, err := io.Copy(io.Discard, resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	if got := resp.Header.Get("Content-Encoding"); (encoding == "gzip") != (got == "gzip") {
		t.Fatalf("bootstrap asked for %s came as %q", encoding, got)
	}
	return n
}

func quantile(d []time.Duration, q float64) time.Duration {
	s := slices.Clone(d)
	slices.Sort(s)
	return s[min(len(s)-1, int(float64(len(s))*q))]
}

func p50(d []time.Duration) time.Duration { return quantile(d, 0.50) }
func p95(d []time.Duration) time.Duration { return quantile(d, 0.95) }

func ms(d time.Duration) float64 { return float64(d.Microseconds()) / 1000 }
