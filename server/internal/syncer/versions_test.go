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

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// writing is a note people type in as a test's clock goes on.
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
	for _, res := range w.push("owner", op("subnotebook", p, hlcAt(w.now, "a"), newSubnotebook("House")), op("note", w.id, hlcAt(w.now, "a"), newNote(p, nil, "One"))) {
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
	wantStatus(w.t, w.push(role, op("note_update", uuid.NewString(), hlcAt(w.now, role), noteRow(w.id, u)))[0], "applied")
}

// restores writes the text whole.
func (w *writing) restores(after time.Duration, role, md string) {
	w.t.Helper()
	w.now = w.now.Add(after)
	wantStatus(w.t, w.push(role, op("note", w.id, hlcAt(w.now, role), map[string]any{"body": md}))[0], "applied")
}

// pulls gives the devices the document as the server has it.
func (w *writing) pulls() {
	w.t.Helper()
	snap, err := w.svc.Bootstrap(context.Background(), w.users["owner"], w.ws)
	must(w.t, err)
	w.updates = nil
	for _, r := range snap.Rows {
		if r.Entity == "note_update" && r.Fields["note_id"] == w.id {
			u, err := base64.StdEncoding.DecodeString(r.Fields["data"].(string))
			must(w.t, err)
			w.updates = append(w.updates, u)
		}
	}
}

func (w *writing) history() []syncer.NoteVersion {
	w.t.Helper()
	v, err := w.svc.NoteVersions(context.Background(), w.users["owner"], w.ws, w.id)
	must(w.t, err)
	return v
}

// Two people typing by turns each have one version, not one for every push,
// so what was written the day before is still there after them.
func TestTwoWhoWriteTogetherKeepTheirHistory(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWriting(t, d, time.Now().UTC().Truncate(time.Millisecond).Add(-48*time.Hour))
		w.types(0, "owner", "The finished note, as of yesterday.")
		w.now = w.now.Add(24 * time.Hour)
		a, b := "", ""
		for i := range 60 {
			a += fmt.Sprintf(" a%d", i)
			w.types(time.Second, "owner", "The finished note, as of today."+a+"\n\nB"+b)
			b += fmt.Sprintf(" b%d", i)
			w.types(time.Second, "member", "The finished note, as of today."+a+"\n\nB"+b)
		}
		v := w.history()
		var who []string
		for _, x := range v {
			who = append(who, x.ActorName)
		}
		if !slices.Equal(who, []string{"member", "owner", "owner"}) {
			t.Fatalf("two minutes of two people typing left versions of %v", who)
		}
		if v[0].Body != w.rowFields("note", w.id)["body"] || v[2].Body != "The finished note, as of yesterday." {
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
		const long = "A paragraph of the note that has taken someone all morning to get right."
		for what, change := range map[string]func(w *writing){
			"a cut":     func(w *writing) { w.types(time.Second, "owner", "x") },
			"a restore": func(w *writing) { w.restores(time.Second, "owner", long[:len(long)-7]) },
		} {
			w := newWriting(t, d, time.Now().UTC().Truncate(time.Millisecond).Add(-time.Hour))
			w.types(0, "owner", "A paragraph")
			w.types(time.Second, "member", long)
			change(w)
			w.pulls()
			now, _ := w.rowFields("note", w.id)["body"].(string)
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

func (w *writing) names(id, name string) *syncer.NoteVersion {
	w.t.Helper()
	ctx := context.Background()
	var v *syncer.NoteVersion
	var err error
	if id == "" {
		v, err = w.svc.NameNote(ctx, w.users["owner"], w.ws, w.id, name)
	} else {
		v, err = w.svc.NameVersion(ctx, w.users["owner"], w.ws, w.id, id, name)
	}
	must(w.t, err)
	return v
}

// says is a history, oldest first, each version with its name.
func (w *writing) says() []string {
	w.t.Helper()
	out := []string{}
	for _, v := range w.history() {
		out = append(out, strings.TrimPrefix(v.Name+": "+v.Body, ": "))
	}
	slices.Reverse(out)
	return out
}

// A version with a name says what it said when it was named, whoever types on and however
// soon, and nothing that was there before it is written over either.
func TestANamedVersionIsNotWrittenOver(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWriting(t, d, time.Now().UTC().Truncate(time.Hour))
		w.types(time.Second, "member", "One")
		w.types(time.Second, "owner", "One two")
		if v := w.names("", "Before the rewrite"); v.Name != "Before the rewrite" || v.Body != "One two" || v.ActorName != "owner" {
			t.Fatalf("named %+v", v)
		}
		w.types(time.Second, "owner", "One two three")
		w.types(time.Second, "owner", "One two three four")
		// Naming what has a name already leaves both.
		w.names("", "Four")
		w.names("", "Also four")
		w.types(time.Second, "owner", "Five")
		want := []string{"One", "Before the rewrite: One two", "Four: One two three four", "Also four: One two three four", "Five"}
		if got := w.says(); !slices.Equal(got, want) {
			t.Fatalf("history = %q, want %q", got, want)
		}
		// An older one takes a name, another, and none.
		first := w.history()[4].ID
		w.names(first, "Start")
		w.names(first, "The start")
		if got := w.says()[0]; got != "The start: One" {
			t.Errorf("renamed, it is %q", got)
		}
		w.names(first, "")
		if got := w.says()[0]; got != "One" {
			t.Errorf("without its name it is %q", got)
		}
	})
}

// However much is written after it and however old it is, a version with a name stays.
func TestANamedVersionIsNeverThinnedOut(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWriting(t, d, time.Now().UTC().Truncate(24*time.Hour).Add(9*time.Hour))
		w.restores(time.Minute, "owner", "Kept")
		w.names("", "Mine")
		w.restores(time.Minute, "owner", "Not kept")
		syncer.SetMaxHistory(t, 5_000)
		for i := range 12 {
			w.restores(time.Minute, "owner", fmt.Sprintf("%s %d", strings.Repeat("x", 1_000), i))
		}
		w.now = w.now.Add(400 * 24 * time.Hour)
		w.restores(0, "owner", "A year on")
		got := w.says()
		if got[0] != "Mine: Kept" || slices.Contains(got, "Not kept") || got[len(got)-1] != "A year on" {
			t.Fatalf("a year on the history has %.40q", got)
		}
	})
}

// Whoever may read a note's history may name what is in it, and nobody else; and a name is
// one line, of a note that says something.
func TestWhoNamesAVersion(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWriting(t, d, time.Now().UTC())
		w.types(time.Second, "owner", "One two")
		id := w.history()[0].ID
		if _, err := w.svc.NameNote(ctx, w.users["member"], w.ws, w.id, "Theirs"); err != nil {
			t.Errorf("an editor: %v", err)
		}
		if _, err := w.svc.NameVersion(ctx, w.users["guest"], w.ws, w.id, id, "No"); apperr.KindOf(err) != apperr.NotFound {
			t.Errorf("a guest without the note: %v", err)
		}
		other := newWriting(t, d, time.Now().UTC())
		other.types(time.Second, "owner", "Other")
		for what, version := range map[string]string{"another note's version": other.history()[0].ID, "one that is gone": uuid.NewString()} {
			if _, err := w.svc.NameVersion(ctx, w.users["owner"], w.ws, w.id, version, "No"); apperr.KindOf(err) != apperr.NotFound {
				t.Errorf("%s: %v", what, err)
			}
		}
		for _, name := range []string{"", " ", "Two\nlines", strings.Repeat("x", 101)} {
			if _, err := w.svc.NameNote(ctx, w.users["owner"], w.ws, w.id, name); apperr.KindOf(err) != apperr.Invalid {
				t.Errorf("the name %.20q: %v", name, err)
			}
		}
		empty := uuid.NewString()
		w.push("owner", op("note", empty, hlcAt(w.now, "a"), newNote(nil, nil, "")))
		if _, err := w.svc.NameNote(ctx, w.users["owner"], w.ws, empty, "Nothing"); err == nil {
			t.Error("a note that says nothing was given a version")
		}
	})
}

// A device is given the newest of a history, as many as it asks for and no more text than
// it has room for, and hears whether there is more.
func TestTheNewestOfAHistory(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWriting(t, d, time.Now().UTC().Truncate(time.Hour))
		for i := range 5 {
			w.restores(time.Second, "owner", fmt.Sprintf("Text %d", i))
		}
		newest := func(limit int) (out []string) {
			t.Helper()
			all, err := w.svc.NewestVersions(context.Background(), w.users["owner"], w.ws, w.id, limit)
			must(t, err)
			for _, v := range all {
				out = append(out, fmt.Sprintf("%.6s %v", v.Body, v.More))
			}
			return out
		}
		if got := newest(2); !slices.Equal(got, []string{"Text 4 false", "Text 3 true"}) {
			t.Errorf("the newest two are %q", got)
		}
		if got := newest(5); len(got) != 5 || got[4] != "Text 0 false" {
			t.Errorf("all five are %q", got)
		}
		w.restores(time.Second, "owner", strings.Repeat("long ", 180_000))
		w.restores(time.Second, "owner", strings.Repeat("more ", 180_000))
		if got := newest(5); !slices.Equal(got, []string{"more m true"}) {
			t.Errorf("of the long ones there are %q", got)
		}
	})
}
