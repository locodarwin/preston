package syncer

import (
	"errors"
	"regexp"
	"strings"
	"unicode"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/find"
)

// The synced entities and their fields. The table drives validation, the
// row SQL and the merge, so adding a field means adding it here, in a
// migration for both dialects, and in web/src/lib/sync/entities.ts.

// Schema is the version of the synced entities, which every push names:
// a device running another version is refused with "update required"
// before any of its ops is applied, and keeps them until it has
// reloaded. Raise it, with SYNC_SCHEMA in web/src/lib/sync/entities.ts,
// whenever ops from an older app would be refused or misread (a new
// required field, a renamed or removed one, a new kind of block in a
// document), and add the step in web/src/lib/sync/outbox.ts that rewrites
// the edits an older app kept. TestSchemaFingerprint fails when the fields
// change, as a reminder to decide.
const Schema = 1

type kind int

const (
	kString kind = iota // one line, trimmed, length-limited
	kText               // any lines, length-limited
	kEnum
	kTime // RFC 3339 in JSON, a timestamp in the database
	kRef  // the ID of another entity in the same notebook
	kBool // true or false
	kInt  // a whole number
	kSelf // the user making the change; set by them alone
	kJSON // any JSON value, stored as text, length-limited
	kUser // a person, whom only the server names
)

type field struct {
	name      string
	kind      kind
	required  bool // must be given when the row is created
	nullable  bool
	immutable bool // set at creation, never changed
	serverSet bool // only the server sets it
	max       int  // characters, for strings and text; the largest kInt
	min       int
	enum      []string
	ref       string // entity a kRef points at
	// check further validates a string field's value (a sort key).
	check func(string) error
	// shape checks a kJSON field's value, decoded with UseNumber, for the
	// JSON types the app reads (shapes.go); schema is that shape for the
	// API reference, as lines of OpenAPI under the property.
	shape  func(any) error
	schema []string
	// list says that a kJSON field is a list of which two people may change each their
	// own part while apart (lists.go). In one that is anyCase, words that differ only
	// in capitals are the same thing.
	list, anyCase bool
	// words says that two people may each write their own words in the field while apart
	// (words.go).
	words wordy
	// def is the value a REST create fills in when the field is not given,
	// the same as the migration's DEFAULT and DEFAULTS in entities.ts. A
	// nullable field's is null without saying so; required fields have
	// none. It is not part of what Fingerprint sums up.
	def any
	// doc says what the field means where its name does not, for the API
	// reference.
	doc string
}

type entity struct {
	name   string
	table  string
	fields []field
	// subnotebookOf names the field holding the row's subnotebook, or "id" for a
	// subnotebook itself: whoever is in that subnotebook sees the row (scope.go). A
	// row with none there is the notebook's own, for members only, unless
	// privateTo names someone. An entity with neither this nor a parent is for
	// members only too, like the templates.
	subnotebookOf string
	// level is how much someone must be allowed to do in the subnotebook to write
	// the row; the zero is authz.All.
	level authz.Level
	// privateTo names the field holding the user who alone sees the row,
	// owners and admins included in those who do not (a word of their own, a
	// note in their Unfiled). Where it is null the row is its subnotebook's or the
	// notebook's.
	privateTo string
	// parent names the field holding the row this one hangs off, and
	// parentEntity what that is (a note, a file): whoever sees
	// that sees the row.
	parent       string
	parentEntity string
	// notebookWide rows (a notebook's themes) are seen by every member,
	// guests too.
	notebookWide bool
	// adminsOnly rows (notebook themes) are made and changed by owners
	// and admins alone; everyone else only reads them.
	adminsOnly bool
	// owner names the field holding the user who alone may change the row
	// (a comment's author); admins may still delete it.
	owner string
	// serverCreated rows (attachments) are made only by the server.
	serverCreated bool
	// quiet rows leave no history of their own: a document's updates,
	// whose text has it (docs.go).
	quiet bool
	// internal rows sync to devices but are not offered by the REST API:
	// a document's Yjs updates, which the API reads and writes as Markdown
	// through the body.
	internal bool
	// worked are what the REST API says of a row besides its fields, worked
	// out from them as it answers and never stored, synced or written.
	worked []field
}

// noteBodyDoc says what a note's body is, for the API reference.
const noteBodyDoc = "The note as Markdown. The note itself is a live document that merges what everyone types; the server writes it here as Markdown after every change, and a write here becomes a change to it that replaces only the blocks that differ."

// noteSubnotebookDoc and unfiledByDoc say where a note is.
const (
	noteSubnotebookDoc = "The subnotebook it is in, or null while it is unfiled. A note under another is always in the same place as that note: to move a note under another set parent_id, and to the top of a subnotebook set subnotebook_id with parent_id null. Everything under it and on it goes along. To take a note out of a subnotebook you need to be able to delete it there, and to be an editor where it goes. Moving several at once: POST /notebooks/{notebookId}/note-moves."
	unfiledByDoc       = "Whose Unfiled it is in, which is you, or null while it is in a subnotebook. Nobody else sees a note there, or can tell that it exists. The server works it out from subnotebook_id, so it can be left out."
)

// noteNameDoc says what a note's name is.
const noteNameDoc = "What the note is called: its title, or while it has none the day it is the daily note of (Tuesday, December 22, 2026), the first line of its text, or Untitled note while there is no text either."

const dayDoc = "The day it is someone's daily note of, as 2026-12-22, or null for any other note. Each person has one a day in a notebook, so a new note given a day is that one: it is opened if it is there, and otherwise it is made in your Daily notes, unless you say where. It never changes."

// ownerDoc says whose a subnotebook is, for the API reference.
const ownerDoc = "Whose it is: whoever made it, until they hand it to someone else (PUT /notebooks/{notebookId}/subnotebooks/{subnotebookId}/owner). In a subnotebook that is not private, the notebook's owners and admins can do what its owner can."

// checkedOutByDoc says what a file's check-out is, for the API reference.
const checkedOutByDoc = "Who has the file checked out, or null while nobody does. While someone does, only they add a version of it, delete it or delete its versions; anyone may still read, download, rename, move and link it. Check it out with your own user ID and in with null; an owner or admin may release someone else's check-out with null, and they are told. POST /notebooks/{notebookId}/files/{fileId}/check-out and /check-in do the same."

// fieldValueDoc says what a note's field may hold.
const fieldValueDoc = "What it says, or empty. By kind: short_text, date and choice are one line of 500 characters at most (a date is as it was typed, and a choice may be one the template no longer has); long_text is any text; number is digits, with a point before decimals; link is the ID of a note you can see, whose title is never part of it; picture is the ID of one of the note's own files."

// lockedByDoc says what a note's lock is, for the API reference.
const lockedByDoc = "Who locked the note, or null while it is not locked. While it is locked nobody changes its title, text, tags, font, place or files, deletes it, or comments on it; anyone who may edit the note may lock it (with their own user ID) or unlock it (with null)."

// changedByDoc says who last changed a note.
const changedByDoc = "Who last changed it: its title, text, tags, fields or place. Null once their account is gone."

// tagsDoc says what a note's tags are.
const tagsDoc = "Its tags. A tag is letters and digits of any language, - and _, with no spaces; a slash puts one inside another, so house/roof is in house. Capitals make no difference: a note has house or House, not both. #words in the body are text, and make no tag. Changing one on every note at once: POST /notebooks/{notebookId}/tag-changes."

// templateTagsDoc says what a template's tags are.
const templateTagsDoc = "The tags a note made from it starts with, in the same form as a note's. Everyone in the notebook sees them, its guests aside. Changing them changes no note."

// commentBodyDoc says what a comment's body is.
const commentBodyDoc = "The comment as Markdown, read as GitHub reads comments: a line break is a line break, and HTML shows as the words typed. It may hold headings, bold, italic, strikethrough, code, links, lists, checklists (- [ ] and - [x]), quotes and code blocks. A mention is @[Name](user:<user ID>), which tells that person; a link to an address in the app with ?note=<note ID> refers to that note. The app writes note as its words and shows the name it has now, only to those who can open it. An image shows only when it is one of the note's own files, ![words](/api/v1/notebooks/<notebook ID>/attachments/<attachment ID>/file); any other stays as the words written."

// themeBodyDoc says what a notebook theme's body is.
const themeBodyDoc = "The theme document, as GET /me/themes gives a person's own: a built-in base and the tokens it changes. It is checked as strictly as a person's own theme is; its id and name are the app's to replace with the row's."

// MaxThemeBytes bounds a notebook theme's body, as a person's own.
const MaxThemeBytes = accounts.MaxThemeBytes

// sortKeyDoc explains every sort_key.
const sortKeyDoc = "Orders rows in their list: a fractional key (web/src/lib/sync/sortkey.ts) compared byte by byte. On create, leave it out to put the row after every other row of its kind."

var palette = []string{"red", "orange", "amber", "yellow", "lime", "green", "teal", "cyan", "blue", "indigo", "purple", "pink"}

// sortedBy is how a subnotebook's notes can be listed.
var sortedBy = []string{"hand", "name", "changed", "made"}

const (
	sortByDoc   = "How its notes are listed, for everyone: hand (by their sort_key), name, changed (the last changed first) or made (the newest first). Pinned notes come first in any of them. The sort_keys stay as they are, for when it is by hand again."
	iconDoc     = "What shows beside its name: an emoji, or the name of one of the app's icons, such as house; or empty for the usual one."
	pinnedDoc   = "When it was pinned, or null. Pinned notes come first among those beside them."
	archivedDoc = "When it was put away, or null. Such a note is in none of the lists; search and links still find it. Archiving a note does not archive the notes under it: archive them too, at the same time, so that they come back with it."
)

// maxIcon bounds an icon: an emoji can be a good many characters.
const maxIcon = 40

// iconName is the name of one of the app's icons.
var iconName = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)

// checkIcon holds an icon to a name or an emoji. Which names there are is the app's to know:
// one it doesn't have shows as the usual icon.
func checkIcon(s string) error {
	if s == "" || iconName.MatchString(s) {
		return nil
	}
	for _, r := range s {
		// A key cap (1 and U+20E3, say) is a digit and what goes on it.
		if unicode.IsLetter(r) || unicode.IsSpace(r) || unicode.IsControl(r) || strings.ContainsRune("<>&\"'`", r) {
			return errors.New("must be an emoji, or the name of an icon")
		}
	}
	return nil
}

// languageTag is the shape of a BCP 47 language tag, such as en-US.
var languageTag = regexp.MustCompile(`^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$`)

// checkLanguage: a language tag, or nothing.
func checkLanguage(s string) error {
	if s != "" && !languageTag.MatchString(s) {
		return errors.New("must be a language tag, such as en-US")
	}
	return nil
}

var entities = map[string]*entity{
	"subnotebook": {
		name: "subnotebook", table: "subnotebooks", subnotebookOf: "id",
		fields: []field{
			{name: "name", kind: kString, required: true, min: 1, max: 200, words: shortWords},
			{name: "description", kind: kText, max: 10_000, def: "", words: anyWords},
			{name: "color", kind: kEnum, enum: palette, def: "blue"},
			{name: "icon", kind: kString, max: maxIcon, def: "", check: checkIcon, doc: iconDoc},
			{name: "sort_by", kind: kEnum, enum: sortedBy, def: "hand", doc: sortByDoc},
			{name: "language", kind: kString, max: 35, def: "en-US", check: checkLanguage, doc: "The language it is written in, for the spell checker, as a BCP 47 tag such as en-US, or empty."},
			{name: "sort_key", kind: kString, required: true, min: 1, max: 64, check: validateKey, doc: sortKeyDoc},
			{name: "archived_at", kind: kTime, nullable: true},
			{name: "owner_id", kind: kUser, nullable: true, serverSet: true, doc: ownerDoc},
			{name: "private", kind: kBool, serverSet: true, def: false, doc: "Whether it is hidden from everyone in the notebook who is not in it themselves."},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	},
	// What a new note can start from. A note made from one has its fields,
	// text and tags for its own, so changing a template changes no note.
	"note_template": {
		name: "note_template", table: "note_templates",
		fields: []field{
			{name: "name", kind: kString, required: true, min: 1, max: 200, words: shortWords},
			{name: "color", kind: kEnum, enum: palette, def: "blue"},
			{name: "fields", kind: kJSON, list: true, max: 100_000, def: []any{}, shape: templateFieldsShape, schema: templateFieldsSchema,
				doc: "The fields a note made from it starts with, in order."},
			{name: "body", kind: kText, max: 100_000, def: "", words: anyWords, doc: "The Markdown a note made from it starts with."},
			{name: "tags", kind: kJSON, list: true, anyCase: true, max: 50_000, def: []any{}, shape: tagsShape, schema: tagsSchema, doc: templateTagsDoc},
			{name: "sort_key", kind: kString, required: true, min: 1, max: 64, check: validateKey, doc: sortKeyDoc},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	},
	// A note is in a subnotebook, or in one person's Unfiled (notes.go).
	"note": {
		name: "note", table: "notes", subnotebookOf: "subnotebook_id", privateTo: "unfiled_by",
		fields: []field{
			// The three say where it is. settleNote keeps them together, and
			// followMoves takes the notes under one that moves along.
			{name: "subnotebook_id", kind: kRef, ref: "subnotebook", nullable: true, doc: noteSubnotebookDoc},
			{name: "unfiled_by", kind: kSelf, nullable: true, doc: unfiledByDoc},
			{name: "parent_id", kind: kRef, ref: "note", nullable: true, doc: "The note it is under, in the same place, or null at the top. Notes go 64 deep at most."},
			{name: "created_by", kind: kSelf, required: true, immutable: true},
			{name: "changed_by", kind: kUser, nullable: true, serverSet: true, doc: changedByDoc},
			{name: "day", kind: kString, nullable: true, immutable: true, max: 10, check: validDay, doc: dayDoc},
			{name: "template_id", kind: kRef, ref: "note_template", nullable: true, doc: "The template it was made from or goes by, or null. A note made here with one and without tags starts with the template's; its fields and text are yours to add. Changing it changes nothing else of the note."},
			{name: "title", kind: kString, max: 200, def: "", words: shortWords, doc: "The title it was given, or empty. name says what it is called without one."},
			{name: "body", kind: kText, max: 1_000_000, def: "", doc: noteBodyDoc},
			{name: "aliases", kind: kJSON, list: true, max: 50_000, def: []any{}, shape: aliasesShape, schema: aliasesSchema, doc: "Other names for what the note is about, found by search and by links as its title is."},
			{name: "tags", kind: kJSON, list: true, anyCase: true, max: 50_000, def: []any{}, shape: tagsShape, schema: tagsSchema, doc: tagsDoc},
			{name: "icon", kind: kString, max: maxIcon, def: "", check: checkIcon, doc: iconDoc},
			{name: "picture_id", kind: kRef, ref: "note_attachment", nullable: true, doc: "Its picture, one of the note's own files, or null."},
			{name: "sort_key", kind: kString, required: true, min: 1, max: 64, check: validateKey, doc: sortKeyDoc},
			{name: "deleted_at", kind: kTime, nullable: true},
			{name: "pinned_at", kind: kTime, nullable: true, doc: pinnedDoc},
			{name: "archived_at", kind: kTime, nullable: true, doc: archivedDoc},
			// A lock against accidents, not a permission (locks.go).
			{name: "locked_by", kind: kSelf, nullable: true, doc: lockedByDoc},
			{name: "locked_at", kind: kTime, nullable: true, doc: "When the note was locked, or null while it is not. The server sets it when locked_by comes to name someone, and clears it with the lock; a time a write gives is not taken."},
		},
		worked: []field{{name: "name", kind: kString, doc: noteNameDoc}},
	},
	// A field on a note, a row each, so that two people filling in different
	// ones both keep their words. It has its name and kind itself: a guest
	// has no templates to read them from, and a template may change or lose
	// the field.
	"note_field": {
		name: "note_field", table: "note_fields", parent: "note_id", parentEntity: "note",
		fields: []field{
			{name: "note_id", kind: kRef, ref: "note", required: true, immutable: true},
			{name: "field_id", kind: kString, nullable: true, immutable: true, max: 64, check: validID, doc: "The id of the template's field it is, or null for a field of the note's own."},
			{name: "name", kind: kString, required: true, min: 1, max: 200, doc: "What it is called, as the template called it when the note got it."},
			{name: "kind", kind: kEnum, required: true, immutable: true, enum: fieldKinds, doc: "What it holds."},
			{name: "value", kind: kText, max: 20_000, def: "", doc: fieldValueDoc},
			{name: "sort_key", kind: kString, required: true, min: 1, max: 64, check: validateKey, doc: sortKeyDoc},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	},
	"note_update": {
		name: "note_update", table: "note_updates", parent: "note_id", parentEntity: "note", quiet: true, internal: true,
		fields: []field{
			{name: "note_id", kind: kRef, ref: "note", required: true, immutable: true},
			// One Yjs update (version 1) to the note's body, as base64. About 3 MB
			// at most, which a document merged into one row stays under.
			{name: "data", kind: kText, required: true, immutable: true, min: 1, max: maxRowChars, check: validUpdate},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	},
	// Comments pinned to text in a note. A thread is where they are pinned and
	// whether they are resolved; anyone who can comment may change that.
	"note_thread": {
		name: "note_thread", table: "note_threads", parent: "note_id", parentEntity: "note", level: authz.Comment,
		fields: []field{
			{name: "note_id", kind: kRef, ref: "note", required: true, immutable: true},
			{name: "created_by", kind: kSelf, required: true, immutable: true},
			{name: "quote", kind: kText, required: true, immutable: true, max: 2_000,
				doc: "The words the thread was pinned to when it was made. It goes back to them if its pin stops resolving. Empty (with an empty anchor) for a thread on the note as a whole, pinned to no words."},
			{name: "anchor", kind: kString, immutable: true, max: 2_000, def: "",
				doc: "Where the thread is pinned: positions in the note's live document, which only the app reads. Empty pins it by its quote."},
			{name: "resolved_at", kind: kTime, nullable: true},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	},
	"note_comment": {
		name: "note_comment", table: "note_comments", parent: "note_id", parentEntity: "note", level: authz.Comment, owner: "author_id",
		fields: []field{
			{name: "note_id", kind: kRef, ref: "note", required: true, immutable: true},
			{name: "thread_id", kind: kRef, ref: "note_thread", required: true, immutable: true},
			{name: "author_id", kind: kSelf, required: true, immutable: true},
			{name: "body", kind: kText, required: true, min: 1, max: 20_000, doc: commentBodyDoc},
			{name: "edited_at", kind: kTime, nullable: true},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	},
	// A drawing in a note. The note's document holds a block naming
	// it, and its shapes are rows of their own, so two people editing
	// different shapes keep both.
	"note_drawing": {
		name: "note_drawing", table: "note_drawings", parent: "note_id", parentEntity: "note",
		fields: []field{
			{name: "note_id", kind: kRef, ref: "note", required: true, immutable: true},
			{name: "name", kind: kString, max: 200, def: "", words: shortWords},
			{name: "grid", kind: kBool, def: true, doc: "Whether the editor shows its dot grid."},
			{name: "snap", kind: kBool, def: true, doc: "Whether shapes snap to the grid and to each other as they move."},
			{name: "made_by", kind: kSelf, required: true, immutable: true},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	},
	"drawing_shape": {
		name: "drawing_shape", table: "drawing_shapes", parent: "note_id", parentEntity: "note",
		fields: []field{
			{name: "note_id", kind: kRef, ref: "note", required: true, immutable: true},
			{name: "drawing_id", kind: kRef, ref: "note_drawing", required: true, immutable: true},
			{name: "kind", kind: kEnum, required: true, immutable: true, enum: shapeKinds},
			{name: "box", kind: kJSON, required: true, max: 200, shape: boxShape, schema: boxSchema,
				doc: `Where the shape is, in the drawing's own pixels: {"x", "y", "w", "h"}, numbers, x and y its top left. A line's or arrow's box holds its points. A group's and a layer's mean nothing.`},
			{name: "points", kind: kJSON, nullable: true, max: 200_000, shape: pointsShape, schema: pointsSchema,
				doc: "A pen stroke's points, or a line's or arrow's ends when they are not on a shape: [[x, y], ...], in the drawing's pixels, from the corner of the box. A path begins each of its parts with [0], or [1] for a closed one, and a point the line curves at has its two handles too: [x, y, x1, y1, x2, y2]."},
			{name: "text", kind: kText, max: 2_000, def: "", words: anyWords},
			{name: "style", kind: kJSON, max: 2_000, def: map[string]any{}, shape: drawingStyleShape, schema: drawingStyleSchema,
				doc: `How it looks and what it is in, each part optional: fill and stroke (names of theme colors, or #rrggbb, or #rrggbbaa for a see-through one), rounded, bold and italic (true or false), size ("s", "m" or "l"), route ("straight", "elbow" or "curved"), start and end (arrowheads: "none" or "arrow"), dash ("solid", "dashed" or "dotted"), fromSide and toSide ("top", "right", "bottom" or "left").`},
			{name: "from_id", kind: kRef, ref: "drawing_shape", nullable: true, doc: "The shape a line or arrow starts on, which it follows."},
			{name: "to_id", kind: kRef, ref: "drawing_shape", nullable: true, doc: "The shape a line or arrow ends on, which it follows."},
			{name: "image_id", kind: kRef, ref: "note_attachment", nullable: true, doc: "The note's file a picture shows."},
			{name: "sort_key", kind: kString, required: true, min: 1, max: 64, check: validateKey, doc: "Which shapes are drawn over which: higher keys over lower ones. " + sortKeyDoc},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	},
	// Files (files.go): a notebook's folders and files and each subnotebook's,
	// in one tree. subnotebook_id null is Notebook Files, which guests never
	// see; a subnotebook's are its Files tab. A folder's parent and a file's
	// folder are in the same subnotebook.
	"folder": {
		name: "folder", table: "folders", subnotebookOf: "subnotebook_id",
		fields: []field{
			{name: "subnotebook_id", kind: kRef, ref: "subnotebook", nullable: true,
				doc: "The subnotebook whose Files tab holds the folder, or null for Notebook Files. Moving a folder to another subnotebook moves what it holds too: set theirs as well, the folder first."},
			{name: "parent_id", kind: kRef, ref: "folder", nullable: true, doc: "The folder it is in, in the same subnotebook, or null for the top of its subnotebook's files or of Notebook Files."},
			{name: "name", kind: kString, required: true, min: 1, max: 255, check: checkFileName},
			{name: "made_by", kind: kSelf, required: true, immutable: true},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	},
	"file": {
		name: "file", table: "files", subnotebookOf: "subnotebook_id", serverCreated: true,
		fields: []field{
			{name: "subnotebook_id", kind: kRef, ref: "subnotebook", nullable: true, doc: "The subnotebook whose Files tab holds the file, or null for Notebook Files."},
			{name: "folder_id", kind: kRef, ref: "folder", nullable: true, doc: "The folder it is in, in the same subnotebook, or null for the top."},
			{name: "name", kind: kString, required: true, min: 1, max: 255, check: checkFileName},
			{name: "uploaded_by", kind: kSelf, required: true, immutable: true},
			{name: "deleted_at", kind: kTime, nullable: true},
			// Held by one person while they change it elsewhere (locks.go).
			{name: "checked_out_by", kind: kSelf, nullable: true, doc: checkedOutByDoc},
			{name: "checked_out_at", kind: kTime, nullable: true, doc: "When the file was checked out, or null while it is not. It goes with checked_out_by; a write that gives checked_out_by alone fills it in."},
		},
	},
	// A file's bytes as uploaded once. The newest live version is the
	// file's current one.
	"file_version": {
		name: "file_version", table: "file_versions", parent: "file_id", parentEntity: "file", serverCreated: true,
		fields: []field{
			{name: "file_id", kind: kRef, ref: "file", required: true, immutable: true},
			{name: "number", kind: kInt, required: true, serverSet: true, doc: "1 for the first upload, one more for each version after it."},
			{name: "mime", kind: kString, required: true, serverSet: true, min: 1, max: 255},
			{name: "size", kind: kInt, required: true, serverSet: true},
			{name: "storage_key", kind: kString, required: true, serverSet: true, min: 1, max: 255},
			{name: "uploaded_by", kind: kSelf, required: true, immutable: true},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	},
	// A file a note links to, which shows its newest version.
	"note_file": {
		name: "note_file", table: "note_files", parent: "note_id", parentEntity: "note",
		fields: []field{
			{name: "note_id", kind: kRef, ref: "note", required: true, immutable: true},
			{name: "file_id", kind: kRef, ref: "file", required: true, immutable: true},
			{name: "added_by", kind: kSelf, required: true, immutable: true},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	},
	// A file uploaded to a note.
	"note_attachment": {
		name: "note_attachment", table: "note_attachments", parent: "note_id", parentEntity: "note", serverCreated: true,
		fields: []field{
			{name: "note_id", kind: kRef, ref: "note", required: true, immutable: true},
			{name: "filename", kind: kString, required: true, min: 1, max: 255},
			{name: "mime", kind: kString, required: true, serverSet: true, min: 1, max: 255},
			{name: "size", kind: kInt, required: true, serverSet: true},
			{name: "storage_key", kind: kString, required: true, serverSet: true, min: 1, max: 255},
			{name: "uploaded_by", kind: kSelf, required: true, immutable: true},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	},
	// A word the spell checker accepts, in a person's own list, a subnotebook's or
	// the notebook's: the last has neither a user nor a subnotebook.
	"dictionary_word": {
		name: "dictionary_word", table: "dictionary_words", subnotebookOf: "subnotebook_id", privateTo: "user_id",
		fields: []field{
			{name: "user_id", kind: kSelf, nullable: true, immutable: true, doc: "You, for a word in your own list, which nobody else sees; or null. With this and subnotebook_id both null the word is in the notebook's list, for its members."},
			{name: "subnotebook_id", kind: kRef, ref: "subnotebook", nullable: true, immutable: true, doc: "The subnotebook whose list it is in, or null. A word has this or user_id or neither, never both."},
			{name: "word", kind: kString, required: true, immutable: true, min: 1, max: 100, check: oneLine, doc: "The word, exactly as it is accepted: Mara and mara are two words."},
			{name: "ignored", kind: kBool, def: false, doc: "true for a word to pass over everywhere rather than one to learn: its plural and possessive are not accepted with it."},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	},
	// A search someone keeps under a name of theirs. Nobody else sees it.
	"saved_search": {
		name: "saved_search", table: "saved_searches", privateTo: "user_id",
		fields: []field{
			{name: "user_id", kind: kSelf, required: true, immutable: true, doc: "You: nobody else sees it."},
			{name: "name", kind: kString, required: true, min: 1, max: 100, check: oneLine},
			{name: "query", kind: kString, def: "", max: find.MaxQuery, check: oneLine, doc: "What is typed to search, as it was typed: see q of GET .../notes."},
			{name: "filters", kind: kJSON, max: 5_000, def: []any{}, shape: filtersShape, schema: filtersSchema, doc: "What is picked beside that, one of each kind at most, with IDs, so that a new name of a subnotebook changes nothing."},
			{name: "sort_key", kind: kString, required: true, min: 1, max: 64, check: validateKey, doc: sortKeyDoc},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	},
	// A note or a subnotebook that someone keeps at hand. Nobody else sees which.
	// They are IDs and no references: what one names may go, or leave their sight.
	"favorite": {
		name: "favorite", table: "favorites", privateTo: "user_id",
		fields: []field{
			{name: "user_id", kind: kSelf, required: true, immutable: true, doc: "You: nobody else sees it."},
			{name: "note_id", kind: kString, nullable: true, immutable: true, max: 64, check: validID, doc: "The note it is, or null. A favorite has this or subnotebook_id."},
			{name: "subnotebook_id", kind: kString, nullable: true, immutable: true, max: 64, check: validID, doc: "The subnotebook it is, or null."},
			{name: "sort_key", kind: kString, required: true, min: 1, max: 64, check: validateKey, doc: sortKeyDoc},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	},
	"notebook_theme": {
		name: "notebook_theme", table: "notebook_themes", notebookWide: true, adminsOnly: true,
		fields: []field{
			{name: "name", kind: kString, required: true, min: 1, max: 60},
			{name: "body", kind: kJSON, required: true, max: MaxThemeBytes, shape: themeShape,
				schema: []string{"type: object"}, doc: themeBodyDoc},
			{name: "source_id", kind: kString, nullable: true, max: 64, check: validID,
				doc: "The id of the publisher's own theme this is a copy of (GET /me/themes), for updating it from that theme again; null when it has none."},
			{name: "suggested_at", kind: kTime, nullable: true,
				doc: "When it was suggested to everyone. The notebook suggests one theme at a time: the one suggested last. Null when it is not suggested."},
			{name: "published_by", kind: kSelf, nullable: true, doc: "Who published it, or updated it, last."},
			{name: "published_at", kind: kTime, nullable: true, doc: "When it was published, or updated, last."},
			{name: "sort_key", kind: kString, required: true, min: 1, max: 64, check: validateKey, doc: sortKeyDoc},
			{name: "deleted_at", kind: kTime, nullable: true, doc: "When it was unpublished."},
		},
	},
}

// syncOrder is the order bootstrap reads entities in: parents first.
var syncOrder = []string{"subnotebook", "note_template", "note", "note_update",
	"note_thread", "note_comment", "note_attachment", "note_field", "note_drawing", "drawing_shape", "folder", "file", "file_version", "note_file",
	"dictionary_word", "saved_search", "favorite", "notebook_theme"}

func validID(s string) error {
	if !idPattern.MatchString(s) {
		return errors.New("is not a valid ID")
	}
	return nil
}

func (e *entity) field(name string) *field {
	for i := range e.fields {
		if e.fields[i].name == name {
			return &e.fields[i]
		}
	}
	return nil
}
