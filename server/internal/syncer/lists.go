package syncer

import (
	"encoding/json"
	"reflect"
	"slices"
)

// A field that holds a list (a note's other names, a template's fields) is not one value
// that the last edit sets: two people who each add a name while apart mean both. An op
// that changes one says what the list was before (Op.Was), and what the op did to it is
// done to the list there is, also when that is newer than the op.

// merger merges lists. With anyCase, words that differ only in capitals are one thing.
type merger struct{ anyCase bool }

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
		out := map[string]any{}
		for k, v := range theirs {
			if _, had := before[k]; !had || my[k] != nil {
				out[k] = v
			}
		}
		for k, v := range my {
			if there, ok := theirs[k]; ok {
				v = m.item(there, before[k], v)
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
func mergedList(f *field, now, mine any, was json.RawMessage, most int) (any, int, error) {
	m := merger{f.anyCase}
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

func listOf(val any) []any {
	text, _ := val.(jsonText)
	return listIn([]byte(text))
}

func sameList(a, b any) bool { return reflect.DeepEqual(listOf(a), listOf(b)) }
