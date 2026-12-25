package syncer

import (
	"encoding/json"
	"maps"
	"reflect"
	"slices"
	"strings"
	"time"
)

// A field that holds a list (a note's other names, a template's fields) is not one value
// that the last edit sets: two people who each add a name while apart mean both. An op
// that changes one says what the list was before (Op.Was), and what the op did to it is
// done to the list there is, also when that is newer than the op.

// merger merges lists. With anyCase, words that differ only in capitals are one thing.
type merger struct {
	anyCase bool
	// Of the things in it that have an ID, two people may each have set the same part to
	// something else. The newest of those stands, whichever is heard of last: name is the
	// list's, and clocks the row's, where partKey has when a part was set.
	name   string
	clocks map[string]string
	op     Op
	now    time.Time
}

// partKey is where the clock of a part of a thing in a list is, among those of its row. It
// is the server's own: a device hears of the clocks of fields alone (snapshot).
func partKey(list, id, part string) string { return list + "/" + id + "/" + part }

func isPartKey(name string) bool { return strings.Contains(name, "/") }

// sets notes that the op set a part, and says whether what it set stands if someone else
// set it to something else.
func (m merger) sets(id, part string) bool {
	if m.clocks == nil || id == "" {
		return true
	}
	key := partKey(m.name, id, part)
	clock, known := m.clocks[key]
	if !known {
		clock = m.clocks[m.name] // set by an app from before this was kept, no later than that
	}
	if !isNewer(m.op.HLC, clock, m.now) {
		return false
	}
	m.clocks[key] = max(m.op.HLC, clock)
	return true
}

// into does to a list what an op did: takes out what it took out, puts in what it put
// in, and changes what it changed. What one took out while another changed it stays, as
// it was changed. Things are known by themselves, or by their id. The list stays
// in the order it has, or is in the op's if the op put it in another. What is new comes at
// the end if it was put there, and else after what it was put after and what others have
// put there since.
func (m merger) into(now, was, mine []any) []any {
	keyOf, byKey := m.keyOf, m.byKey
	before, wanted, there := byKey(was), byKey(mine), byKey(now)
	kept := func(list []any) []any {
		out := []any{}
		for _, item := range list {
			k := keyOf(item)
			_, had := before[k]
			my, want := wanted[k]
			theirs, is := there[k]
			switch {
			case is && want:
				if m.anyCase && !had {
					my = theirs // both put it in: it stays as the first wrote it
				}
				out = append(out, m.item(theirs, before[k], my))
			case is && (!had || !reflect.DeepEqual(theirs, before[k])): // put in or changed by someone else
				out = append(out, theirs)
			case want && (!had || !reflect.DeepEqual(my, before[k])): // put in or changed by this op
				out = append(out, my)
			}
		}
		return out
	}
	base, more := kept(now), kept(mine)
	if !slices.Equal(m.order(was, wanted), m.order(mine, before)) {
		base, more = more, base
	}
	in := byKey(base)
	at, last := 0, -1
	for i, item := range more {
		if _, ok := in[keyOf(item)]; ok {
			last = i
		}
	}
	for i, item := range more {
		if _, ok := in[keyOf(item)]; ok {
			at = 1 + slices.IndexFunc(base, func(x any) bool { return keyOf(x) == keyOf(item) })
			continue
		}
		for at < len(base) {
			if i > last {
				at = len(base)
				break
			}
			if _, old := before[keyOf(base[at])]; old {
				break
			}
			at++
		}
		base = slices.Insert(base, at, item)
		at++
	}
	return base
}

// item does to one thing of a list, or a part of it, what an op did to it.
func (m merger) item(now, was, mine any) any {
	if reflect.DeepEqual(mine, was) {
		return now
	}
	switch my := mine.(type) {
	case map[string]any:
		theirs, ok := now.(map[string]any)
		if !ok {
			return mine
		}
		before, _ := was.(map[string]any)
		id, _ := my["id"].(string)
		out := map[string]any{}
		for k, v := range theirs {
			if _, had := before[k]; !had || my[k] != nil {
				out[k] = v
			}
		}
		for k, v := range my {
			there, ok := theirs[k]
			if _, isList := v.([]any); !ok || isList || reflect.DeepEqual(v, before[k]) {
				if ok {
					v = m.item(there, before[k], v)
				}
				out[k] = v
				continue
			}
			isNews := m.sets(id, k)
			if both, ok := m.words(id, k, there, before[k], v); ok {
				v = both
			} else if !isNews && !reflect.DeepEqual(there, before[k]) {
				v = there
			}
			out[k] = v
		}
		return out
	case []any:
		theirs, ok := now.([]any)
		before, had := was.([]any)
		if ok && had {
			return m.into(theirs, before, my)
		}
	}
	return mine
}

// words is a name that two people wrote in, with what both did, as in any field for a few
// words (words.go).
func (m merger) words(id, part string, now, was, mine any) (string, bool) {
	before, had := was.(string)
	theirs, is := now.(string)
	my, isText := mine.(string)
	if id == "" || part != "name" || !had || !is || !isText {
		return "", false
	}
	var own *[2]int
	if at, typed := m.op.Own[partKey(m.name, id, part)]; typed {
		own = &at
	}
	out, clash := mergeTyped(before, my, theirs, own)
	out = strings.TrimSpace(out)
	return out, !clash && nameShape(out, maxAlias) == nil
}

// keyOf is what a thing in a list is known by.
func (m merger) keyOf(item any) string {
	if thing, ok := item.(map[string]any); ok {
		item = thing["id"]
	}
	s, _ := item.(string)
	if m.anyCase {
		return sameCase(s)
	}
	return s
}

func (m merger) byKey(list []any) map[string]any {
	out := make(map[string]any, len(list))
	for _, item := range list {
		out[m.keyOf(item)] = item
	}
	return out
}

// order is the keys of a list that another has too, as they come.
func (m merger) order(list []any, other map[string]any) []string {
	var out []string
	for _, item := range list {
		if _, ok := other[m.keyOf(item)]; ok {
			out = append(out, m.keyOf(item))
		}
	}
	return out
}

func listIn(text []byte) []any {
	var list []any
	if json.Unmarshal(text, &list) != nil {
		return nil
	}
	return list
}

// mergedList is what comes of a list there is once an op has changed it. With most, what
// the op puts in goes only as far as that many, and it says how many it left out.
func mergedList(f *field, now, mine any, was json.RawMessage, most int, clocks map[string]string, op Op, at time.Time) (any, int, error) {
	m := merger{anyCase: f.anyCase, name: f.name, clocks: clocks, op: op, now: at}
	there := listOf(now)
	list := m.into(there, listIn(was), listOf(mine))
	left := 0
	if had := m.byKey(there); most > 0 {
		for i := len(list) - 1; i >= 0 && len(list) > most; i-- {
			if _, old := had[m.keyOf(list[i])]; !old {
				list = slices.Delete(list, i, i+1)
				left++
			}
		}
	}
	raw, err := json.Marshal(list)
	if err != nil {
		return nil, 0, err
	}
	val, err := decode(f, raw)
	return val, left, err
}

// setParts notes when the parts of the things in a list were set, for a list that an op
// replaced, and lets go of the clocks of what is gone.
func setParts(clocks map[string]string, name string, before, after any, hlc string) {
	m := merger{}
	was, is := m.byKey(listOf(before)), m.byKey(listOf(after))
	maps.DeleteFunc(clocks, func(key, _ string) bool {
		list, rest, isPart := strings.Cut(key, "/")
		id, _, _ := strings.Cut(rest, "/")
		return isPart && list == name && is[id] == nil
	})
	for id, item := range is {
		thing, _ := item.(map[string]any)
		had, _ := was[id].(map[string]any)
		for part, v := range thing {
			if key := partKey(name, id, part); part != "id" && !reflect.DeepEqual(v, had[part]) && clocks[key] < hlc {
				clocks[key] = hlc
			}
		}
	}
}

func listOf(val any) []any {
	text, _ := val.(jsonText)
	return listIn([]byte(text))
}

func sameList(a, b any) bool { return reflect.DeepEqual(listOf(a), listOf(b)) }
