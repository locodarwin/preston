package syncer_test

import (
	"context"
	"encoding/base64"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// writing is a section people type in as a test's clock goes on.
type writing struct {
	*world
	now     time.Time
	id      string
	updates [][]byte
}

func newWriting(t *testing.T, d *db.DB, start time.Time) *writing {
	w := &writing{world: newWorld(t, d), now: start, id: uuid.NewString()}
	w.svc.SetNow(func() time.Time { return w.now })
	p := uuid.NewString()
	for _, res := range w.push("owner", op("project", p, hlcAt(w.now, "a"), newProject("Book")), op("section", w.id, hlcAt(w.now, "a"), newSection(p, "One"))) {
		wantStatus(t, res, "applied")
	}
	return w
}

// types has someone's edit make the text md, after a while.
func (w *writing) types(after time.Duration, role, md string) {
	w.t.Helper()
	w.now = w.now.Add(after)
	u := edit(w.t, map[string]uint64{"owner": 11, "member": 12}[role], md, w.updates...)
	w.updates = append(w.updates, u)
	wantStatus(w.t, w.push(role, op("section_update", uuid.NewString(), hlcAt(w.now, role), sectionRow(w.id, u)))[0], "applied")
}

// restores writes the text whole.
func (w *writing) restores(after time.Duration, role, md string) {
	w.t.Helper()
	w.now = w.now.Add(after)
	wantStatus(w.t, w.push(role, op("section", w.id, hlcAt(w.now, role), map[string]any{"body": md}))[0], "applied")
}

// pulls gives the devices the document as the server has it.
func (w *writing) pulls() {
	w.t.Helper()
	snap, err := w.svc.Bootstrap(context.Background(), w.users["owner"], w.ws)
	must(w.t, err)
	w.updates = nil
	for _, r := range snap.Rows {
		if r.Entity == "section_update" && r.Fields["section_id"] == w.id {
			u, err := base64.StdEncoding.DecodeString(r.Fields["data"].(string))
			must(w.t, err)
			w.updates = append(w.updates, u)
		}
	}
}

func (w *writing) history() []syncer.DocVersion {
	w.t.Helper()
	v, err := w.svc.SectionVersions(context.Background(), w.users["owner"], w.ws, w.id)
	must(w.t, err)
	return v
}

// Two people typing by turns each have one version, not one for every push,
// so what was written the day before is still there after them.
func TestCoAuthorsKeepTheirHistory(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWriting(t, d, time.Now().UTC().Truncate(time.Millisecond).Add(-48*time.Hour))
		w.types(0, "owner", "The finished chapter, as of yesterday.")
		w.now = w.now.Add(24 * time.Hour)
		a, b := "", ""
		for i := range 60 {
			a += fmt.Sprintf(" a%d", i)
			w.types(time.Second, "owner", "The finished chapter, as of today."+a+"\n\nB"+b)
			b += fmt.Sprintf(" b%d", i)
			w.types(time.Second, "member", "The finished chapter, as of today."+a+"\n\nB"+b)
		}
		v := w.history()
		var who []string
		for _, x := range v {
			who = append(who, x.ActorName)
		}
		if !slices.Equal(who, []string{"member", "owner", "owner"}) {
			t.Fatalf("two minutes of two people typing left versions of %v", who)
		}
		if v[0].Body != w.rowFields("section", w.id)["body"] || v[2].Body != "The finished chapter, as of yesterday." {
			t.Errorf("the newest is %q and the oldest %q", v[0].Body, v[2].Body)
		}
	})
}

// A long sitting with no pause leaves a version for each quarter of an hour
// of it, and one of the whole text as it was just before it was wiped.
func TestALongSessionIsKeptAsItGoes(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWriting(t, d, time.Now().UTC().Truncate(time.Millisecond).Add(-48*time.Hour))
		s := "Start."
		for i := range 45 { // three hours
			s += fmt.Sprintf(" Sentence %d.", i)
			w.types(4*time.Minute, "owner", s)
		}
		if n := len(w.history()); n < 10 || n > 13 {
			t.Errorf("three hours of writing left %d versions", n)
		}
		w.types(time.Minute, "owner", "x")
		w.types(time.Second, "owner", "x and on")
		v := w.history()
		if v[0].Body != "x and on" || v[1].Body != s {
			t.Errorf("after a wipe the newest versions are %.40q and %.40q, want what followed and the whole text", v[0].Body, v[1].Body)
		}
	})
}

// Someone who types on after another person's cut, or after a restore, does
// not write over what they had before it.
func TestTypingOnKeepsWhatWasBefore(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		const long = "A paragraph of the scene that has taken someone all morning to get right."
		for what, change := range map[string]func(w *writing){
			"a cut":     func(w *writing) { w.types(time.Second, "owner", "x") },
			"a restore": func(w *writing) { w.restores(time.Second, "owner", long[:len(long)-7]) },
		} {
			w := newWriting(t, d, time.Now().UTC().Truncate(time.Millisecond).Add(-time.Hour))
			w.types(0, "owner", "A paragraph")
			w.types(time.Second, "member", long)
			change(w)
			w.pulls()
			now, _ := w.rowFields("section", w.id)["body"].(string)
			w.types(time.Second, "member", now+" And then.")
			kept := false
			for _, v := range w.history() {
				kept = kept || v.Body == long && v.ActorName == "member"
			}
			if !kept {
				t.Errorf("after %s the member typed over their own version", what)
			}
		}
	})
}

// A history has no more than its bounds allow whatever writes to it, and
// what goes is the finest of it.
func TestAHistoryIsThinnedAsItGrows(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWriting(t, d, time.Now().UTC().Truncate(24*time.Hour).Add(-9*24*time.Hour+10*time.Hour))
		for day := range 9 {
			for i := range 3 {
				w.restores(time.Minute, "owner", fmt.Sprintf("Day %d, %s", day, strings.Repeat("|", i+1)))
			}
			w.now = w.now.Add(24*time.Hour - 3*time.Minute)
		}
		last := map[string]int{}
		for _, v := range w.history() {
			last[strings.TrimRight(v.Body, "|")]++
		}
		for day := range 9 {
			want := 1 // the last of its hour, and the longest
			if day >= 7 {
				want = 3 // the last two days whole
			}
			if n := last[fmt.Sprintf("Day %d, ", day)]; n != want {
				t.Errorf("day %d has %d versions, want %d", day, n, want)
			}
		}
	})
}
