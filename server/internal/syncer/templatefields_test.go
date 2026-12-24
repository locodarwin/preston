package syncer_test

import (
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// Two devices give a note the same template while apart, so both make its fields, with
// nothing in them. What one of them has typed there stays, whichever is heard of first.
// Here a is the device that writes, and b the one that makes the field last.
func TestAFieldMadeOnTwoDevicesKeepsWhatIsInIt(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		start := time.Now().Add(-30 * time.Second)
		at := func(s int, node string) string { return hlcAt(start.Add(time.Duration(s)*time.Second), node) }
		home := w.subnotebook("Home")
		now := time.Now().UTC().Format(time.RFC3339Nano)
		// An app from before makes a field with one op of its own time; this one says how it
		// starts under a clock older than any, and that it is there with an op of now.
		old := func(note, field, clock string) []syncer.Op {
			return []syncer.Op{op("note_field", field, clock, fieldOn(note, "color", "Color", "short_text", ""))}
		}
		starts := func(note, field, clock string) []syncer.Op {
			how := fieldOn(note, "color", "Color", "short_text", "")
			delete(how, "deleted_at")
			return []syncer.Op{
				op("note_field", field, "0000000000000-0000"+clock[18:], how),
				op("note_field", field, clock, map[string]any{"deleted_at": nil}),
			}
		}
		for app, makes := range map[string]func(note, field, clock string) []syncer.Op{"an older app": old, "this app": starts} {
			t.Run(app, func(t *testing.T) {
				field := func() (string, func(second int, node string, fields map[string]any) syncer.Op, func(second int, node string) []syncer.Op) {
					note := uuid.NewString()
					w.all("owner", op("note", note, at(0, "a"), merge(newNote(home, nil, "Paint"), map[string]any{"created_by": w.users["owner"]})))
					id := syncer.NoteFieldID(note, "color")
					return id, func(second int, node string, fields map[string]any) syncer.Op {
						return op("note_field", id, at(second, node), fields)
					}, func(second int, node string) []syncer.Op { return makes(note, id, at(second, node)) }
				}
				holds := func(what, id, value, name string, live bool) {
					t.Helper()
					got := w.rowFields("note_field", id)
					if got["value"] != value || got["name"] != name || (got["deleted_at"] == nil) != live {
						t.Errorf("%s: the field is %q, %q, deleted at %v", what, got["name"], got["value"], got["deleted_at"])
					}
				}
				green := map[string]any{"value": "Sea green"}
				named := map[string]any{"name": "Paint color"}
				gone := map[string]any{"deleted_at": now}

				id, says, made := field()
				w.all("owner", made(1, "a")...)
				w.all("owner", says(2, "a", green), says(3, "a", named))
				w.all("owner", made(4, "b")...)
				holds("made again after", id, "Sea green", "Paint color", true)
				w.all("owner", says(5, "b", map[string]any{"value": ""}))
				holds("emptied by hand", id, "", "Paint color", true)
				w.all("owner", says(4, "a", map[string]any{"value": "Late"}))
				holds("emptied by hand, and then heard of what was typed before", id, "", "Paint color", true)

				id, says, made = field()
				w.all("owner", made(4, "b")...)
				w.all("owner", made(1, "a")...)
				w.all("owner", says(2, "a", green), says(3, "a", named))
				holds("heard of the other way round", id, "Sea green", "Paint color", true)
				w.all("owner", made(6, "c")...)
				w.all("owner", says(5, "d", map[string]any{"value": "Sky blue"}))
				holds("made a third time, and then written in", id, "Sky blue", "Paint color", true)

				id, says, made = field()
				w.all("owner", made(1, "a")...)
				w.all("owner", says(2, "a", green), says(3, "a", gone))
				w.all("owner", made(4, "b")...)
				holds("taken off, and made again since", id, "Sea green", "Color", true)
				w.all("owner", says(5, "a", gone))
				holds("taken off by hand", id, "Sea green", "Color", false)

				// Another template takes the fields that are empty off the note.
				id, says, made = field()
				w.all("owner", made(1, "a")...)
				w.all("owner", says(2, "a", green))
				before := w.seq()
				unused := says(3, "b", gone)
				unused.IfBlank = true
				w.all("owner", unused)
				holds("taken off as empty, which it is not", id, "Sea green", "Color", true)
				if got := w.pulled("owner", before); !strings.Contains(got, `"deleted_at":null`) {
					t.Errorf("nothing tells the device that the field stayed: %s", got)
				}

				id, says, made = field()
				w.all("owner", made(1, "a")...)
				unused = says(3, "b", gone)
				unused.IfBlank = true
				w.all("owner", unused)
				holds("taken off as empty", id, "", "Color", false)
				w.all("owner", says(2, "a", green))
				holds("taken off as empty, and then heard of what was typed", id, "Sea green", "Color", true)
			})
		}
	})
}
