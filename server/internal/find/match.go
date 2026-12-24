package find

import (
	"cmp"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/locodarwin/preston/server/internal/notename"
)

// Note is what of a note is read and filtered by.
type Note struct {
	ID, Title, Body string
	// Day is the day a daily note is of, or empty.
	Day           string
	Aliases, Tags []string
	Fields        []Field
	// Subnotebook is empty for a note in Unfiled.
	Subnotebook, CreatedBy, ChangedBy string
	Made, Changed                     time.Time
}

// Field is a field on a note.
type Field struct {
	Name, Kind, Value string
}

// folded is a note as it is looked through. Paragraphs, and each of the others,
// are lines of their own.
type folded struct {
	names string // its name and other names, each between two line breaks
	about string // tags as #house/roof, and fields
	text  string
}

var lineBreak = regexp.MustCompile(`\r\n|\r|\n`)

func read(n Note) folded {
	names := []string{notename.Of(notename.Titled(n.Title, n.Day), n.Body)}
	for _, a := range n.Aliases {
		names = append(names, notename.Squeeze(a))
	}
	var about []string
	for _, t := range n.Tags {
		about = append(about, "#"+t)
	}
	for _, f := range n.Fields {
		value := f.Value
		if f.Kind == "link" || f.Kind == "picture" {
			value = "" // only an ID
		}
		for i, line := range lineBreak.Split(value, -1) {
			if i == 0 {
				line = f.Name + ": " + line
			}
			if line = notename.Squeeze(line); line != "" {
				about = append(about, line)
			}
		}
	}
	return folded{
		names: Fold("\n" + strings.Join(names, "\n") + "\n"),
		about: Fold(strings.Join(about, "\n")),
		text:  Fold(strings.Join(textLines(n.Body), "\n")),
	}
}

// textLines are the lines of a text that say something, as they read: the letter
// for a code such as &#97;, and none of what only the app reads.
func textLines(body string) []string {
	var out []string
	notename.Lines(body, 0, true, true, func(words string) bool {
		if line := notename.Squeeze(words); line != "" {
			out = append(out, line)
		}
		return true
	})
	return out
}

// Named is a subnotebook or a person, and what they are called.
type Named struct {
	ID, Name string
}

// Around says what names and days are in a search, for whoever searches.
type Around struct {
	// Places are the subnotebooks they see, without Unfiled.
	Places []Named
	People []Named
	Me     string
	Zone   *time.Location
}

// DayStart is when a day, as 2026-01-31, starts, or another so many days later.
func (a Around) DayStart(day string, later int) time.Time {
	t, _ := time.Parse(time.DateOnly, day)
	zone := a.Zone
	if zone == nil {
		zone = time.UTC
	}
	return time.Date(t.Year(), t.Month(), t.Day()+later, 0, 0, 0, 0, zone)
}

// Search is what is looked for.
type Search struct {
	words, without []string
	checks         []func(Note) bool
}

// named are the IDs of those a name typed after in: or by: is about: with that
// very name, or else with a word that begins so.
func named(all []Named, typed string) map[string]bool {
	wanted := Fold(typed)
	same, begins := map[string]bool{}, map[string]bool{}
	for _, one := range all {
		name := Fold(notename.Squeeze(one.Name))
		if name == wanted {
			same[one.ID] = true
		}
		if placeIn(name, wanted) == 2 {
			begins[one.ID] = true
		}
	}
	if len(same) > 0 {
		return same
	}
	return begins
}

// New is the search for what someone typed.
func New(terms []Term, around Around) *Search {
	s := &Search{}
	for _, t := range terms {
		var check func(Note) bool
		switch t.Op {
		case "words":
			if words := Fold(t.Value); words == "" {
				continue
			} else if t.Not {
				s.without = append(s.without, words)
			} else {
				s.words = append(s.words, words)
			}
			continue
		case "tag":
			check = HasTag(t.Value)
		case "in":
			ids := named(append([]Named{{Name: "Unfiled"}}, around.Places...), t.Value)
			check = func(n Note) bool { return ids[n.Subnotebook] }
		case "by":
			ids := named(append([]Named{{ID: around.Me, Name: "me"}}, around.People...), t.Value)
			check = func(n Note) bool { return ids[n.CreatedBy] || ids[n.ChangedBy] }
		case "after":
			start := around.DayStart(t.Value, 0)
			check = func(n Note) bool { return !n.Changed.Before(start) }
		case "before":
			start := around.DayStart(t.Value, 0)
			check = func(n Note) bool { return n.Changed.Before(start) }
		}
		if t.Not {
			s.Only(func(n Note) bool { return !check(n) })
		} else {
			s.Only(check)
		}
	}
	return s
}

// Only leaves out the notes a check is false for.
func (s *Search) Only(check func(Note) bool) { s.checks = append(s.checks, check) }

// HasTag says of a note whether it has a tag, or one inside it.
func HasTag(tag string) func(Note) bool {
	wanted := Fold(tag)
	return func(n Note) bool {
		return slices.ContainsFunc(n.Tags, func(t string) bool {
			t = Fold(t)
			return t == wanted || strings.HasPrefix(t, wanted+"/")
		})
	}
}

// Found is a note a search finds, and how well.
type Found struct {
	ID      string
	rank    int
	changed time.Time
}

// Match says whether a note is found.
func (s *Search) Match(n Note) (Found, bool) {
	for _, check := range s.checks {
		if !check(n) {
			return Found{}, false
		}
	}
	rank := 1
	if len(s.words)+len(s.without) > 0 {
		rank = s.rank(read(n))
	}
	return Found{ID: n.ID, rank: rank, changed: n.Changed}, rank > 0
}

// rank is how well a note has the words, or 0 when it does not: 7 is called just
// that, 6 begins with it, 5 has every word at the start of one in its names, 4 has
// every word in them, 3 has some at the start of one in them, 2 has every word at
// the start of one somewhere, and 1 is any other.
func (s *Search) rank(n folded) int {
	for _, w := range s.without {
		if strings.Contains(n.names, w) || strings.Contains(n.about, w) || strings.Contains(n.text, w) {
			return 0
		}
	}
	if len(s.words) == 0 {
		return 1
	}
	inNames, startsInNames, someStart, starts := true, true, false, true
	for _, w := range s.words {
		in := placeIn(n.names, w)
		inNames = inNames && in > 0
		startsInNames = startsInNames && in == 2
		someStart = someStart || in == 2
		if in == 2 {
			continue
		}
		best := placeIn(n.about, w)
		if best < 2 {
			best = max(best, placeIn(n.text, w))
		}
		if in == 0 && best == 0 {
			return 0
		}
		starts = starts && best == 2
	}
	all := strings.Join(s.words, " ")
	switch {
	case strings.Contains(n.names, "\n"+all+"\n"):
		return 7
	case strings.Contains(n.names, "\n"+all):
		return 6
	case startsInNames:
		return 5
	case inNames:
		return 4
	case someStart:
		return 3
	case starts:
		return 2
	}
	return 1
}

// InOrder sorts what was found: the best first, then the newest, and those alike
// in both by ID.
func InOrder(found []Found) {
	slices.SortFunc(found, func(a, b Found) int {
		return cmp.Or(cmp.Compare(b.rank, a.rank), b.changed.Compare(a.changed), cmp.Compare(a.ID, b.ID))
	})
}
