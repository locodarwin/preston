package syncer

import (
	"encoding/json"
	"slices"
	"sort"
	"strings"
	"unicode"

	"github.com/locodarwin/preston/server/internal/notetemplates"
)

// A field that people write words in (a title, a field of a note) is one value too, but
// two who write in it at once mean both. An op that changes one says what it held before
// (Op.Was), and what the op changed is put together with what others have changed since.
// The app does the same with a field that is open (web/src/lib/mergeWords.ts).

// wordy is how an op's change of a field goes together with those of others.
type wordy int

const (
	oneValue   wordy = iota // the newest edit is the value
	shortWords              // words go together, but of two that put others in the place of the same words the newest stays
	anyWords                // words go together, and both stay where two wrote in one place
)

// wordsIn is what a field of a row is to that.
func wordsIn(e *entity, f *field, r *row) wordy {
	if e.name == "note_field" && f.name == "value" {
		switch r.values["kind"] {
		case notetemplates.LongText:
			return anyWords
		case notetemplates.ShortText:
			return shortWords
		}
		return oneValue
	}
	return f.words
}

// mergedWords is what comes of the words there are once an op has changed them. False if
// the op's are to stand by themselves, or not at all, by which is newer.
func mergedWords(how wordy, f *field, now, mine any, was json.RawMessage, own *[2]int) (string, bool) {
	var before *string // null is no text
	theirs, ok := now.(string)
	my, isText := mine.(string)
	if how == oneValue || !ok || !isText || json.Unmarshal(was, &before) != nil || before == nil {
		return "", false
	}
	out, clash := mergeTyped(*before, my, theirs, own)
	if clash && how == shortWords {
		return "", false
	}
	if how == shortWords {
		out = strings.TrimSpace(out) // a word taken out at the end leaves its space
	}
	val, err := decode(f, mustJSON(out))
	if err != nil {
		return "", false // too long for the field
	}
	return val.(string), true
}

func mustJSON(s string) json.RawMessage {
	b, _ := json.Marshal(s) // a string always can be
	return b
}

// joins is what goes with the letter before it: an accent, or a part of an emoji.
func joins(r rune) bool {
	return unicode.Is(unicode.M, r) || r == 0x200d || (r >= 0x1f3fb && r <= 0x1f3ff)
}

func isSpace(r rune) bool { return unicode.IsSpace(r) || r == 0xfeff }

func isWord(r rune) bool {
	return unicode.IsLetter(r) || unicode.IsNumber(r) || strings.ContainsRune("_'’-", r)
}

// isAlone is a letter of a script that puts no spaces between words: each is a word.
func isAlone(r rune) bool {
	return unicode.In(r, unicode.Han, unicode.Hiragana, unicode.Katakana, unicode.Thai) && !joins(r)
}

// tokens is the words, spaces and signs of a text, which make it when put together.
func tokens(text []rune) [][]rune {
	var out [][]rune
	for i := 0; i < len(text); {
		at := i
		first := text[i]
		i++
		for i < len(text) {
			r := text[i]
			switch {
			case isSpace(first):
				if !isSpace(r) {
					goto done
				}
			case joins(r) || text[i-1] == 0x200d:
			case !isWord(first) || isAlone(first) || !isWord(r) || isAlone(r):
				goto done
			}
			i++
		}
	done:
		out = append(out, text[at:i])
	}
	return out
}

func lines(text []rune) [][]rune {
	var out [][]rune
	at := 0
	for i, r := range text {
		if r == '\n' {
			out = append(out, text[at:i+1])
			at = i + 1
		}
	}
	if at < len(text) {
		out = append(out, text[at:])
	}
	return out
}

// change is a run of a text that another has too, or lacks, or has besides.
type change struct {
	kind byte // '=', '-' or '+'
	text []rune
}

// maxCells is how much of two texts is compared word by word, after what they begin and
// end with alike: a thousand changed words, with their spaces, against as many, as in the
// app. Beyond that it goes by lines.
const maxCells = 4_000_000

func wordDiff(before, after []rune) []change {
	out, ok := diff(tokens(before), tokens(after))
	if !ok {
		out, _ = diff(lines(before), lines(after))
	}
	return out
}

// diff is what makes one row of pieces another: the longest that both have in order stays,
// where a word counts for more than the spaces around it. With too much to compare it is
// all replaced, and not ok.
func diff(a, b [][]rune) ([]change, bool) {
	var out []change
	push := func(kind byte, texts ...[]rune) {
		for _, text := range texts {
			if n := len(out); n > 0 && out[n-1].kind == kind {
				out[n-1].text = append(out[n-1].text, text...)
			} else {
				out = append(out, change{kind, slices.Clone(text)})
			}
		}
	}
	start, end := 0, 0
	for start < min(len(a), len(b)) && slices.Equal(a[start], b[start]) {
		start++
	}
	for end < min(len(a), len(b))-start && slices.Equal(a[len(a)-1-end], b[len(b)-1-end]) {
		end++
	}
	push('=', a[:start]...)
	was, is, tail := a[start:len(a)-end], b[start:len(b)-end], a[len(a)-end:]
	n, m := len(was), len(is)
	if n*m > maxCells {
		push('-', was...)
		push('+', is...)
		push('=', tail...)
		return out, false
	}
	// The same number for the same piece, as they are compared often.
	seen := map[string]int32{}
	number := func(list [][]rune) []int32 {
		ids := make([]int32, len(list))
		for i, t := range list {
			id, ok := seen[string(t)]
			if !ok {
				id = int32(len(seen)) //nolint:gosec // as many as there are words
				seen[string(t)] = id
			}
			ids[i] = id
		}
		return ids
	}
	x, y := number(was), number(is)
	best := make([]uint32, (n+1)*(m+1))
	at := func(i, j int) int { return i*(m+1) + j }
	for i := n - 1; i >= 0; i-- {
		worth := uint32(16)
		if isSpace(was[i][0]) {
			worth = 1
		}
		for j := m - 1; j >= 0; j-- {
			if x[i] == y[j] {
				best[at(i, j)] = best[at(i+1, j+1)] + worth
			} else {
				best[at(i, j)] = max(best[at(i+1, j)], best[at(i, j+1)])
			}
		}
	}
	i, j := 0, 0
	for i < n && j < m {
		switch {
		case x[i] == y[j]:
			push('=', was[i])
			i++
			j++
		case best[at(i+1, j)] >= best[at(i, j+1)]:
			push('-', was[i])
			i++
		default:
			push('+', is[j])
			j++
		}
	}
	push('-', was[i:]...)
	push('+', is[j:]...)
	push('=', tail...)
	return out, true
}

// part is a stretch of a text that was replaced: nothing of it, where something was only
// put in.
type part struct {
	from, to int
	put      []rune
	// Whether it began and ended as a word does: after a space, and before one.
	begins, ends bool
	mine         bool
	// Where it is a part of a word that was changed: that word.
	word *part
}

func partsOf(before, after []rune, mine bool) []part {
	var out []part
	at, there := 0, 0
	open, fromAt, fromThere := false, 0, 0
	shut := func() {
		if !open {
			return
		}
		open = false
		from, to, start, end := fromAt, at, fromThere, there
		piece := func() part {
			begins, ends := blankAt(after, start-1), blankAt(after, end)
			if start == end {
				begins = begins || ends
				ends = begins
			}
			return part{from: from, to: to, put: slices.Clone(after[start:end]), begins: begins, ends: ends, mine: mine}
		}
		var word *part
		// Letters put into a word, or taken out of it, and nothing else, are just those.
		first, last, most := 0, 0, min(to-from, end-start)
		for first < most && before[from+first] == after[start+first] {
			first++
		}
		for last < most-first && before[to-1-last] == after[end-1-last] {
			last++
		}
		if most > 0 && first+last == most {
			whole := piece()
			word = &whole
			from, to, start, end = from+first, to-last, start+first, end-last
		}
		// Words put in begin with the space before them, where it may as well be that one.
		if from == to && !isSpace(after[start]) {
			by := 0
			for start+by > 0 && after[start+by-1] == after[end+by-1] && !isSpace(after[start+by]) {
				by--
			}
			if !isSpace(after[start+by]) {
				by = 0
				for end+by < len(after) && after[start+by] == after[end+by] && !isSpace(after[start+by]) {
					by++
				}
			}
			if isSpace(after[start+by]) {
				from, to, start, end = from+by, to+by, start+by, end+by
			}
		}
		p := piece()
		p.word = word
		out = append(out, p)
	}
	for _, c := range wordDiff(before, after) {
		if c.kind == '=' {
			shut()
		} else if !open {
			open, fromAt, fromThere = true, at, there
		}
		if c.kind != '+' {
			at += len(c.text)
		}
		if c.kind != '-' {
			there += len(c.text)
		}
	}
	shut()
	return out
}

// blankAt is whether there is no letter at a place of a text, or no such place.
func blankAt(text []rune, i int) bool { return i < 0 || i >= len(text) || isSpace(text[i]) }

func blank(text []rune) bool {
	return !slices.ContainsFunc(text, func(r rune) bool { return !isSpace(r) })
}

func startsWith(text, with []rune) bool {
	return len(with) <= len(text) && slices.Equal(text[:len(with)], with)
}

// mergeWords is what two people made of one text, in one. What either took out is out and
// what either put in is in, theirs first where both wrote in the same place. It clashes
// if both put other words in the place of the same ones.
func mergeWords(before, mine, theirs string) (string, bool) {
	return mergeTyped(before, mine, theirs, nil)
}

// mergeTyped is that where it is known what of the text before whoever wrote mine had typed
// last (Op.Own): what they put right after it goes on from it, so theirs comes after that.
func mergeTyped(before, mine, theirs string, own *[2]int) (string, bool) {
	if mine == before || mine == theirs {
		return theirs, false
	}
	if theirs == before {
		return mine, false
	}
	base := []rune(before)
	their, my := partsOf(base, []rune(theirs), false), partsOf(base, []rune(mine), true)
	all, my := wholeBy(their, my), wholeBy(my, their)
	if own != nil && (own[0] < 0 || own[1] > len(base) || own[0] > own[1]) {
		own = nil
	}
	if own != nil {
		for i := range all {
			all[i].giveWay(base, *own)
		}
	}
	all = append(all, my...)
	clash := false
	for _, p := range all {
		for _, q := range all {
			if p.mine && !q.mine && p.overlaps(q) &&
				len(p.put) > 0 && len(q.put) > 0 && !slices.Equal(p.put, q.put) {
				clash = true
			}
		}
	}
	// What goes on from what is before it comes first, and last what is one with the word
	// after it, or stands for other words there.
	order := func(p part) int {
		switch {
		case p.to > p.from:
			return 2
		case own != nil && p.mine && own[0] < p.from && p.from <= own[1],
			!blankAt(p.put, 0) && !blankAt(base, p.from-1):
			return -1
		case blankAt(p.put, len(p.put)-1) || blankAt(base, p.from):
			return 0
		}
		return 1
	}
	gone := make([]bool, len(base)+1)
	from := map[int][]part{}
	for _, p := range all {
		for i := p.from; i < p.to; i++ {
			gone[i] = true
		}
		from[p.from] = append(from[p.from], p)
	}
	var out []rune
	// Whether a word ended here in one of them, so that the next letter begins another.
	isEnd := false
	put := func(text []rune, begins bool) {
		if (isEnd || begins) && len(out) > 0 && !isSpace(out[len(out)-1]) && !isSpace(text[0]) {
			out = append(out, ' ')
		}
		out = append(out, text...)
		isEnd = false
	}
	for at := 0; at <= len(base); at++ {
		here := from[at]
		sort.SliceStable(here, func(i, j int) bool { return order(here[i]) < order(here[j]) })
		isFirst := true
		for i, p := range here {
			// The same words sent twice are there once. With own it is known what is new.
			isTwice := own == nil && (slices.ContainsFunc(here[:i], func(q part) bool { return startsWith(q.put, p.put) }) ||
				slices.ContainsFunc(here[i+1:], func(q part) bool { return len(q.put) > len(p.put) && startsWith(q.put, p.put) }))
			if len(p.put) == 0 || isTwice {
				continue
			}
			put(p.put, p.begins || !isFirst)
			isFirst, isEnd = false, p.ends
		}
		for _, p := range here {
			isEnd = isEnd || (len(p.put) == 0 && p.ends)
		}
		if at < len(base) && !gone[at] {
			put(base[at:at+1], false)
		}
	}
	return string(out), clash
}

// overlaps is whether two changes both took out some of the same.
func (p part) overlaps(q part) bool { return max(p.from, q.from) < min(p.to, q.to) }

// wholeBy is these changes, with all or nothing of a word that the other took out.
func wholeBy(parts, others []part) []part {
	out := slices.Clone(parts)
	for i, p := range parts {
		if p.word != nil && slices.ContainsFunc(others, func(q part) bool { return p.word.overlaps(q) }) {
			out[i] = *p.word
		}
	}
	return out
}

// giveWay has what was put in after the last word that another typed, but before the spaces
// they typed after it, come after those too.
func (p *part) giveWay(base []rune, own [2]int) {
	n := own[1] - p.from
	if p.to > p.from || n <= 0 || p.from <= own[0] || n > len(p.put) || !blank(p.put[:n]) || !slices.Equal(base[p.from:own[1]], p.put[:n]) {
		return
	}
	p.put = append(slices.Clone(p.put[n:]), p.put[:n]...)
	p.from, p.to = own[1], own[1]
	p.begins, p.ends = true, blankAt(p.put, len(p.put)-1) || blankAt(base, p.from)
}
