package syncer

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/find"
)

// Finding is what a list of notes is searched by, as the app searches the copy on a
// device: package find holds the two to the same answers. Each part that is empty asks
// for nothing.
type Finding struct {
	// Query is what someone typed: words and tag:, in:, by:, after: and before:.
	Query string
	// Tag is one that the note has, or one inside it.
	Tag string
	// By is the ID of who made or last changed it.
	By string
	// Days as 2026-01-31, both of them in it.
	ChangedFrom, ChangedTo, MadeFrom, MadeTo string
	// Zone is where the days are.
	Zone *time.Location
}

// SearchParams are the names Finding has in the address of a list, and what each asks for.
var SearchParams = []struct{ Name, Doc string }{
	{"q", `Only notes that have these words in their title, other names, text, fields or tags, as search in the app finds them: every word, wherever it is in the note and inside other words too, whatever its case and accents. "Exact words" go in double quotes. tag:house finds a tag and those inside it; in:garden and by:ann go by the name of a subnotebook or person, or a word it starts with (in:unfiled is your Unfiled, by:me is you); after:2026-03-01 is changed on that day or later and before:2026-03-01 is changed before it, by the days of your own time zone. A - before any of them leaves those notes out. What is none of these is searched for as words. At most 500 characters.`},
	{"tag", "Only notes with this tag, or one inside it, whatever its case."},
	{"by", "Only notes that the person with this ID made or was the last to change."},
	{"changed_from", "Only notes last changed on this day or later, as 2026-01-31, in your own time zone."},
	{"changed_to", "Only notes last changed on this day or earlier."},
	{"made_from", "Only notes made on this day or later."},
	{"made_to", "Only notes made on this day or earlier."},
}

// SetParam takes a part of it by its name in SearchParams, or says that it is none.
func (f *Finding) SetParam(name, value string) bool {
	to := map[string]*string{"q": &f.Query, "tag": &f.Tag, "by": &f.By,
		"changed_from": &f.ChangedFrom, "changed_to": &f.ChangedTo, "made_from": &f.MadeFrom, "made_to": &f.MadeTo}[name]
	if to != nil {
		*to = value
	}
	return to != nil
}

// search is the search that a Finding asks for.
func (f *Finding) search(around find.Around) (*find.Search, error) {
	if utf8.RuneCountInString(f.Query) > find.MaxQuery {
		return nil, fieldError("q", "q can have %d characters at most.", find.MaxQuery)
	}
	s := find.New(find.Parse(f.Query), around)
	if tag := strings.Trim(f.Tag, "#/ "); tag != "" {
		s.Only(find.HasTag(tag))
	}
	if f.By != "" {
		s.Only(func(n find.Note) bool { return n.CreatedBy == f.By || n.ChangedBy == f.By })
	}
	changed := func(n find.Note) time.Time { return n.Changed }
	made := func(n find.Note) time.Time { return n.Made }
	for _, day := range []struct {
		name, value string
		of          func(find.Note) time.Time
		last        bool
	}{
		{"changed_from", f.ChangedFrom, changed, false}, {"changed_to", f.ChangedTo, changed, true},
		{"made_from", f.MadeFrom, made, false}, {"made_to", f.MadeTo, made, true},
	} {
		switch {
		case day.value == "":
		case !find.IsDay(day.value):
			return nil, fieldError(day.name, "%s must be a day, such as 2026-01-31.", day.name)
		case day.last:
			end := around.DayStart(day.value, 1)
			s.Only(func(n find.Note) bool { return day.of(n).Before(end) })
		default:
			start := around.DayStart(day.value, 0)
			s.Only(func(n find.Note) bool { return !day.of(n).Before(start) })
		}
	}
	return s, nil
}

// findNotes is List for a search: the notes the viewer sees that it finds, the best
// match first, then the newest. Every note they see is read for it, one at a time.
func (s *Service) findNotes(ctx context.Context, v *viewer, notebookID string, q Query) (Page, error) {
	d := s.st.DB()
	e := entities["note"]
	where, args, err := listWhere(e, v, notebookID, Query{Filters: q.Filters, IncludeDeleted: q.IncludeDeleted})
	if err != nil {
		return Page{}, err
	}
	if !q.IncludeDeleted {
		where += " AND NOT EXISTS (SELECT 1 FROM subnotebooks p WHERE p.id = notes.subnotebook_id AND p.deleted_at IS NOT NULL)"
	}
	around, err := s.searchAround(ctx, d, d.Dialect, v, notebookID, where, args)
	if err != nil {
		return Page{}, err
	}
	around.Zone = q.Find.Zone
	wanted, err := q.Find.search(around)
	if err != nil {
		return Page{}, err
	}
	fields, changed, err := searchFields(ctx, d, d.Dialect, where, args)
	if err != nil {
		return Page{}, err
	}
	rows, err := d.QueryContext(ctx, rebind(d.Dialect, "SELECT id, title, COALESCE(day, ''), body, aliases, tags, COALESCE(subnotebook_id, ''), COALESCE(unfiled_by, ''), created_by, COALESCE(changed_by, created_by), clocks FROM notes"+where), args...)
	if err != nil {
		return Page{}, err
	}
	defer func() { _ = rows.Close() }()
	var found []find.Found
	for rows.Next() {
		var n find.Note
		var aliases, tags, unfiledBy, raw string
		if err := rows.Scan(&n.ID, &n.Title, &n.Day, &n.Body, &aliases, &tags, &n.Subnotebook, &unfiledBy, &n.CreatedBy, &n.ChangedBy, &raw); err != nil {
			return Page{}, err
		}
		if !v.sees(scopeFor(n.Subnotebook, unfiledBy)) {
			s.log.Warn("search left out a note its query let through", "row", n.ID, "user", v.userID)
			continue
		}
		var clocks map[string]string
		if err := json.Unmarshal([]byte(raw), &clocks); err != nil {
			return Page{}, err
		}
		n.Aliases, n.Tags = tagsOf(jsonText(aliases)), tagsOf(jsonText(tags))
		n.Fields = fields[n.ID]
		n.Made, n.Changed = hlcTime(clocks["created_by"]), hlcTime(max(newest(clocks), changed[n.ID]))
		if f, ok := wanted.Match(n); ok {
			found = append(found, f)
		}
	}
	if err := rows.Err(); err != nil {
		return Page{}, err
	}
	_ = rows.Close()
	find.InOrder(found)
	if q.After != "" {
		at := slices.IndexFunc(found, func(f find.Found) bool { return f.ID == q.After })
		if at < 0 {
			return Page{}, fieldError("after", "The last note of the page before is not found any more. Start again without after.")
		}
		found = found[at+1:]
	}
	page := Page{Rows: []Record{}}
	if len(found) > q.Limit {
		found = found[:q.Limit]
		page.Next = found[q.Limit-1].ID
	}
	if len(found) == 0 {
		return page, nil
	}
	ids := make([]any, len(found))
	place := map[string]int{}
	for i, f := range found {
		ids[i], place[f.ID] = f.ID, i
	}
	recs, err := queryRecords(ctx, d, d.Dialect, e, " WHERE id IN ("+marks(len(ids))+")", ids...)
	if err != nil {
		return Page{}, err
	}
	if page.Rows, err = s.seen(ctx, e, v, recs); err != nil {
		return Page{}, err
	}
	slices.SortFunc(page.Rows, func(a, b Record) int { return place[a.ID] - place[b.ID] })
	return page, nil
}

// newest is the newest of a row's clocks.
func newest(clocks map[string]string) string {
	out := ""
	for _, c := range clocks {
		out = max(out, c)
	}
	return out
}

// searchFields are the live fields on the notes that where picks, and the newest clock
// of each note's.
func searchFields(ctx context.Context, q querier, dialect db.Dialect, where string, args []any) (map[string][]find.Field, map[string]string, error) {
	rows, err := q.QueryContext(ctx, rebind(dialect, "SELECT note_id, name, kind, value, clocks FROM note_fields WHERE deleted_at IS NULL AND note_id IN (SELECT id FROM notes"+where+")"), args...)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = rows.Close() }()
	fields, changed := map[string][]find.Field{}, map[string]string{}
	for rows.Next() {
		var id, raw string
		var f find.Field
		if err := rows.Scan(&id, &f.Name, &f.Kind, &f.Value, &raw); err != nil {
			return nil, nil, err
		}
		var clocks map[string]string
		if err := json.Unmarshal([]byte(raw), &clocks); err != nil {
			return nil, nil, err
		}
		fields[id], changed[id] = append(fields[id], f), max(changed[id], newest(clocks))
	}
	return fields, changed, rows.Err()
}

// searchAround is what in: and by: can be about for a viewer: the subnotebooks they see
// and those who made or last changed a note among the ones that where picks. A guest finds
// nothing by the name of someone they are not told of.
func (s *Service) searchAround(ctx context.Context, q querier, dialect db.Dialect, v *viewer, notebookID, where string, args []any) (find.Around, error) {
	around := find.Around{Me: v.userID}
	e := entities["subnotebook"]
	in, more, err := listWhere(e, v, notebookID, Query{})
	if err != nil {
		return around, err
	}
	for _, list := range []struct {
		into  *[]find.Named
		query string
		args  []any
	}{
		{&around.Places, "SELECT id, name FROM subnotebooks" + in, more},
		{&around.People, "SELECT id, name FROM users WHERE id IN (SELECT created_by FROM notes" + where + " UNION SELECT changed_by FROM notes" + where + ")", append(slices.Clone(args), args...)},
	} {
		rows, err := q.QueryContext(ctx, rebind(dialect, list.query), list.args...)
		if err != nil {
			return around, err
		}
		for rows.Next() {
			var n find.Named
			if err := rows.Scan(&n.ID, &n.Name); err != nil {
				_ = rows.Close()
				return around, err
			}
			*list.into = append(*list.into, n)
		}
		err = rows.Err()
		_ = rows.Close()
		if err != nil {
			return around, err
		}
	}
	hidden, err := s.hiddenFrom(ctx, v, notebookID)
	if err != nil {
		return around, err
	}
	around.People = slices.DeleteFunc(around.People, func(n find.Named) bool { return hidden[n.ID] })
	return around, nil
}
