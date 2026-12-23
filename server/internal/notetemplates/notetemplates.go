// Package notetemplates holds the note templates every notebook starts with
// and puts them in a notebook as it is made, in the same transaction. That is
// the only time: they are ordinary rows from then on, to change or delete,
// and one deleted never comes back.
package notetemplates

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/locodarwin/preston/server/internal/ids"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
)

// The kinds of field a template can give a note.
const (
	ShortText = "short_text"
	LongText  = "long_text"
	Number    = "number"
	Date      = "date"
	Choice    = "choice"
	Link      = "link"
	Picture   = "picture"
)

// Field is one field of a template, as its fields column holds it.
type Field struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Kind    string   `json:"kind"`
	Choices []string `json:"choices,omitempty"`
}

// Template is a built-in template. A note's picture and its other names are
// the note's own, so no template lists them as fields.
type Template struct {
	// Key stands for the template in its row's ID and its fields' IDs. It
	// never changes, whatever the template comes to be called.
	Key    string
	Name   string
	Color  string
	Fields []Field
	Body   string
}

// headings is a note's starting text: a heading for each part of it.
func headings(names ...string) string {
	return "## " + strings.Join(names, "\n\n## ")
}

// BuiltIn are the templates, in the order they are listed.
var BuiltIn = []Template{
	{
		Key: "meeting", Name: "Meeting", Color: "blue",
		Fields: []Field{
			{ID: "meeting-date", Name: "Date", Kind: Date},
			{ID: "meeting-where", Name: "Where", Kind: ShortText},
			{ID: "meeting-who", Name: "Who was there", Kind: LongText},
		},
		Body: headings("What we talked about", "What we decided", "Next steps"),
	},
	{
		Key: "person", Name: "Person", Color: "green",
		Fields: []Field{
			{ID: "person-birthday", Name: "Birthday", Kind: Date},
			{ID: "person-email", Name: "Email", Kind: ShortText},
			{ID: "person-phone", Name: "Phone", Kind: ShortText},
			{ID: "person-lives-in", Name: "Lives in", Kind: ShortText},
			{ID: "person-know-from", Name: "How we know each other", Kind: LongText},
		},
		Body: headings("About them", "Last time we talked"),
	},
	{
		Key: "recipe", Name: "Recipe", Color: "orange",
		Fields: []Field{
			{ID: "recipe-serves", Name: "Serves", Kind: Number},
			{ID: "recipe-time", Name: "Time it takes", Kind: ShortText},
			{ID: "recipe-from", Name: "Where it is from", Kind: ShortText},
		},
		Body: headings("Ingredients", "Steps", "Next time"),
	},
	{
		Key: "trip", Name: "Trip", Color: "purple",
		Fields: []Field{
			{ID: "trip-leave", Name: "Leave", Kind: Date},
			{ID: "trip-return", Name: "Come back", Kind: Date},
			{ID: "trip-staying", Name: "Staying at", Kind: LongText},
			{ID: "trip-bookings", Name: "Booking numbers", Kind: LongText},
		},
		Body: headings("Plan", "To pack", "To see"),
	},
	{
		Key: "how-to", Name: "How-to", Color: "teal",
		Fields: []Field{
			{ID: "how-to-needs", Name: "What you need", Kind: LongText},
			{ID: "how-to-checked", Name: "Last checked", Kind: Date},
		},
		Body: headings("Steps", "If it goes wrong"),
	},
}

// ID is the ID of a built-in template in a notebook: made from the two, so
// that an app or a script can tell which of a notebook's templates it is.
func ID(notebookID, key string) string {
	return ids.HashID("note template\n" + notebookID + "\n" + key)
}

// Add puts the built-in templates in a notebook being made, in the
// transaction that makes it. Nothing is logged: no device has the notebook
// yet, and the first copy each takes has them.
func Add(ctx context.Context, q store.Queries, notebookID string, now time.Time) error {
	stamp := fmt.Sprintf("%013d-0000-server", now.UnixMilli())
	clocks := map[string]string{}
	for _, name := range []string{"name", "color", "fields", "body", "sort_key", "deleted_at"} {
		clocks[name] = stamp
	}
	rawClocks, err := json.Marshal(clocks)
	if err != nil {
		return err
	}
	for i, t := range BuiltIn {
		fields, err := json.Marshal(t.Fields)
		if err != nil {
			return err
		}
		if err := q.InsertNoteTemplate(ctx, sqlitedb.InsertNoteTemplateParams{
			ID: ID(notebookID, t.Key), NotebookID: notebookID, Name: t.Name, Color: t.Color,
			Fields: string(fields), Body: t.Body, SortKey: fmt.Sprintf("a%d", i), Clocks: string(rawClocks), Now: now,
		}); err != nil {
			return err
		}
	}
	return nil
}
