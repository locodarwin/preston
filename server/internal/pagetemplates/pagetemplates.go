// Package pagetemplates holds the page templates every library starts with
// and puts them in a library as it is made, in the same transaction. That is
// the only time: they are ordinary rows from then on, to change or delete,
// and one deleted never comes back.
package pagetemplates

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

// The kinds of field a template can give a page.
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

// Template is a built-in template. A page's picture and its other names are
// the page's own, so no template lists them as fields.
type Template struct {
	// Key stands for the template in its row's ID and its fields' IDs. It
	// never changes, whatever the template comes to be called.
	Key        string
	Name       string
	Color      string
	Recognized bool
	Fields     []Field
	Body       string
}

// headings is a page's starting text: a heading for each part of it.
func headings(names ...string) string {
	return "## " + strings.Join(names, "\n\n## ")
}

// BuiltIn are the templates, in the order they are listed.
var BuiltIn = []Template{
	{
		Key: "character", Name: "Character", Color: "blue", Recognized: true,
		Fields: []Field{
			{ID: "character-born", Name: "Born", Kind: Date},
			{ID: "character-role", Name: "Role", Kind: ShortText},
			{ID: "character-home", Name: "Home", Kind: Link},
			{ID: "character-looks", Name: "Looks", Kind: LongText},
			{ID: "character-wants", Name: "Wants", Kind: LongText},
			{ID: "character-afraid-of", Name: "Afraid of", Kind: LongText},
			{ID: "character-fate", Name: "Fate", Kind: LongText},
		},
		Body: headings("Who they are", "Voice", "History", "Book by book"),
	},
	{
		Key: "minor-character", Name: "Minor character", Color: "cyan", Recognized: true,
		Fields: []Field{
			{ID: "minor-character-role", Name: "Role", Kind: ShortText},
			{ID: "minor-character-home", Name: "Home", Kind: Link},
			{ID: "minor-character-looks", Name: "Looks", Kind: ShortText},
			{ID: "minor-character-knows", Name: "Knows", Kind: Link},
		},
		Body: headings("Who they are", "Where they appear"),
	},
	{
		Key: "place", Name: "Place", Color: "green", Recognized: true,
		Fields: []Field{
			{ID: "place-kind", Name: "Kind of place", Kind: ShortText},
			{ID: "place-in", Name: "Part of", Kind: Link},
			{ID: "place-who", Name: "Who lives there", Kind: LongText},
			{ID: "place-held-by", Name: "Held by", Kind: Link},
			{ID: "place-climate", Name: "Climate", Kind: ShortText},
		},
		Body: headings("What it is like", "Getting there", "Rules and customs", "History", "Book by book"),
	},
	{
		Key: "faction", Name: "Faction", Color: "red", Recognized: true,
		Fields: []Field{
			{ID: "faction-kind", Name: "Kind of group", Kind: ShortText},
			{ID: "faction-leader", Name: "Leader", Kind: Link},
			{ID: "faction-based-in", Name: "Based in", Kind: Link},
			{ID: "faction-founded", Name: "Founded", Kind: Date},
			{ID: "faction-size", Name: "Size", Kind: ShortText},
			{ID: "faction-wants", Name: "Wants", Kind: LongText},
			{ID: "faction-allies", Name: "Allies", Kind: LongText},
			{ID: "faction-enemies", Name: "Enemies", Kind: LongText},
		},
		Body: headings("Who they are", "How they work", "Members", "History", "Book by book"),
	},
	{
		Key: "object", Name: "Object", Color: "amber",
		Fields: []Field{
			{ID: "object-kind", Name: "Kind of object", Kind: ShortText},
			{ID: "object-looks", Name: "Looks", Kind: LongText},
			{ID: "object-owner", Name: "Owner", Kind: Link},
			{ID: "object-kept-at", Name: "Kept at", Kind: Link},
			{ID: "object-made", Name: "Made", Kind: Date},
		},
		Body: headings("What it does", "History", "Book by book"),
	},
	{
		Key: "event", Name: "Event", Color: "purple",
		Fields: []Field{
			{ID: "event-start", Name: "Starts", Kind: Date},
			{ID: "event-end", Name: "Ends", Kind: Date},
			{ID: "event-place", Name: "Place", Kind: Link},
			{ID: "event-present", Name: "Who was there", Kind: LongText},
			{ID: "event-outcome", Name: "Outcome", Kind: LongText},
		},
		Body: headings("What happened", "What led to it", "What came of it"),
	},
}

// ID is the ID of a built-in template in a library: made from the two, so
// that an app or a script can tell which of a library's templates it is.
func ID(libraryID, key string) string {
	return ids.HashID("page template\n" + libraryID + "\n" + key)
}

// Add puts the built-in templates in a library being made, in the
// transaction that makes it. Nothing is logged: no device has the library
// yet, and the first copy each takes has them.
func Add(ctx context.Context, q store.Queries, libraryID string, now time.Time) error {
	stamp := fmt.Sprintf("%013d-0000-server", now.UnixMilli())
	clocks := map[string]string{}
	for _, name := range []string{"name", "color", "recognized", "fields", "body", "sort_key", "deleted_at"} {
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
		if err := q.InsertPageTemplate(ctx, sqlitedb.InsertPageTemplateParams{
			ID: ID(libraryID, t.Key), LibraryID: libraryID, Name: t.Name, Color: t.Color, Recognized: t.Recognized,
			Fields: string(fields), Body: t.Body, SortKey: fmt.Sprintf("a%d", i), Clocks: string(rawClocks), Now: now,
		}); err != nil {
			return err
		}
	}
	return nil
}
