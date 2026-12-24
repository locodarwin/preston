package syncer

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/ydoc"
)

// CheckHLC exposes checkHLC to the external tests.
var CheckHLC = checkHLC

// Fingerprint sums up the synced entities as an older app would meet
// them: each entity's fields, their kinds and which are required.
func Fingerprint() string {
	names := slices.Sorted(maps.Keys(entities))
	h := sha256.New()
	for _, n := range names {
		_, _ = fmt.Fprintf(h, "%s\n", n)
		for _, f := range entities[n].fields {
			_, _ = fmt.Fprintf(h, "  %s %d required=%t enum=%v\n", f.name, f.kind, f.required, f.enum)
		}
	}
	return hex.EncodeToString(h.Sum(nil))[:16]
}

// What tags are held to, for shared/tag-vectors.json.
var (
	SameCase      = sameCase
	CheckTag      = checkTag
	TagsChangedTo = tagsChangedTo
)

// The REST internals the external tests check.
var (
	StampAfter  = stampAfter
	KeyAfter    = keyAfter
	ValidateKey = validateKey
)

// SetNow sets the service's clock, which stamps REST writes.
func (s *Service) SetNow(now func() time.Time) { s.now = now }

// BareDefaults makes one row of every entity holding only its required
// fields, so the migrations' DEFAULTs fill the rest, and lists every
// field whose stored value is not the def a REST create would give it.
func (s *Service) BareDefaults(ctx context.Context, notebookID, userID string) ([]string, error) {
	d := s.st.DB()
	made := map[string]string{} // entity -> the ID of its bare row
	var wrong []string
	for _, name := range syncOrder {
		e := entities[name]
		id := uuid.NewString()
		cols := []string{"id", "notebook_id", "clocks", "created_at", "updated_at"}
		now := store.Now()
		args := []any{id, notebookID, "{}", now, now}
		for _, f := range e.fields {
			// A note with no subnotebook is in someone's Unfiled.
			if !f.required && (name != "note" || f.name != "unfiled_by") {
				continue
			}
			var v any
			switch f.kind {
			case kString, kText:
				v = "x"
			case kEnum:
				v = f.enum[0]
			case kTime:
				v = now
			case kRef:
				v = made[f.ref]
			case kSelf:
				v = userID
			case kInt:
				v = int64(1)
			case kJSON:
				v = "1"
			case kBool:
				v = true
			}
			cols = append(cols, f.name)
			args = append(args, v)
		}
		if _, err := d.ExecContext(ctx, rebind(d.Dialect, "INSERT INTO "+e.table+" ("+strings.Join(cols, ", ")+") VALUES ("+marks(len(cols))+")"), args...); err != nil {
			return nil, fmt.Errorf("%s: %w", name, err)
		}
		made[name] = id
		r, err := loadRow(ctx, d, d.Dialect, e, id)
		if err != nil {
			return nil, err
		}
		for i := range e.fields {
			f := &e.fields[i]
			def, ok := defaultOf(f)
			if !ok || name == "note" && f.name == "unfiled_by" {
				continue
			}
			want, _ := json.Marshal(def)
			got, _ := json.Marshal(jsonValue(r.values[f.name]))
			if string(want) != string(got) {
				wrong = append(wrong, fmt.Sprintf("%s.%s: the database gives %s, def is %s", name, f.name, got, want))
			}
		}
	}
	return wrong, nil
}

// SetMaxHistory changes how many bytes of a text's history are kept, until
// the test ends.
func SetMaxHistory(t interface{ Cleanup(func()) }, n int64) {
	was := maxHistory
	maxHistory = n
	t.Cleanup(func() { maxHistory = was })
}

// MaxDocParts exposes a document's bound on parts to the external tests.
const MaxDocParts = maxDocParts

// WorkedID is the ID a row with these fields gets.
func WorkedID(entity, notebookID string, fields map[string]any) string {
	return workedIDOf(entities[entity], notebookID, fields)
}

// SetPause has fn called at each point of a read where a move may come in
// between, until the test ends.
func (s *Service) SetPause(t interface{ Cleanup(func()) }, fn func(step string)) {
	s.pause = fn
	t.Cleanup(func() { s.pause = nil })
}

// SetMaxPull changes about how many bytes a pull answers with, until the test
// ends.
func SetMaxPull(t interface{ Cleanup(func()) }, n int) {
	was := maxPullBytes
	maxPullBytes = n
	t.Cleanup(func() { maxPullBytes = was })
}

// SetRenderer puts another renderer of bodies in the place of the server's for a test, and
// returns what puts it back.
func SetRenderer(write func(*ydoc.Node) string) func() {
	was := writeBody
	writeBody = write
	return func() { writeBody = was }
}

// RendererSetting is where the server notes that the bodies were written again.
const RendererSetting = rendererSetting

// NamedElsewhere is one run of the purge's readings: whether a text in a notebook other than
// but names a note file.
func (s *Service) NamedElsewhere() func(ctx context.Context, but, picture string) (bool, error) {
	n := namedElsewhere{}
	return func(ctx context.Context, but, picture string) (bool, error) {
		err := n.read(ctx, s.st.DB(), s.st.DB().Dialect, but)
		return n.have(but, picture), err
	}
}

// Exchanged is every field that an export knows what to do with, by its entity, with
// whether an export has it.
func Exchanged() map[string]map[string]bool {
	out := map[string]map[string]bool{}
	for name, fields := range exchanged {
		out[name] = map[string]bool{}
		for f, how := range fields {
			out[name][f] = how != let && how != measured && how != inDoc
		}
	}
	return out
}

// EntityFields are the fields of every entity.
func EntityFields() map[string][]string {
	out := map[string][]string{}
	for name, e := range entities {
		for _, f := range e.fields {
			out[name] = append(out[name], f.name)
		}
	}
	return out
}
