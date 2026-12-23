package syncer

import (
	"errors"
	"regexp"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/authz"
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
	kRef  // the ID of another entity in the same library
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
	// def is the value a REST create fills in when the field is not given,
	// the same as the migration's DEFAULT and DEFAULTS in entities.ts. A
	// nullable field's is null without saying so; required fields have
	// none. It is not part of what Fingerprint sums up.
	def any
	// doc says what the field means where its name does not, for the API
	// reference.
	doc string
}

// partFor is the part of a project a row is in when a field has a value.
type partFor struct {
	value any
	part  authz.Part
}

type entity struct {
	name   string
	table  string
	fields []field
	// projectOf names the field holding the row's project, or "id" for a
	// project itself, and part which part of it the row is in; together they
	// decide who sees it and who may change it (scope.go). A null project is
	// something of the library's own or a series', which guests never see.
	// An entity with neither this nor a parent is for members only, like
	// the series.
	projectOf string
	part      authz.Part
	// partBy names a field that decides the part, by partOf; part is for any
	// other value of it.
	partBy string
	partOf []partFor
	// level is how much someone must be allowed to do with that part to
	// write the row; the zero is authz.All. bodyOnly is what a change to the
	// body alone needs instead.
	level    authz.Level
	bodyOnly authz.Level
	// privateTo names the field holding the user who alone sees the row,
	// admins included in those who do not (a jot). Where it is null the row
	// is its project's or series'.
	privateTo string
	// parent names the field holding the row this one hangs off, and
	// parentEntity what that is (a page, a section, a file): whoever sees
	// that sees the row.
	parent       string
	parentEntity string
	// libraryWide rows (a library's themes) are seen by every member,
	// guests too.
	libraryWide bool
	// adminsOnly rows (library themes) are made and changed by owners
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
}

// sectionBodyDoc and pageBodyDoc say what a body is, for the API reference.
const (
	sectionBodyDoc = "The section's text as Markdown. The text itself is a live document that merges what everyone types; the server writes it here as Markdown after every change, and a write here becomes a change to it that replaces only the blocks that differ."
	pageBodyDoc    = "The page as Markdown. The page itself is a live document that merges what everyone types; the server writes it here as Markdown after every change, and a write here becomes a change to it that replaces only the blocks that differ."
)

// ownerDoc says whose a project is, for the API reference.
const ownerDoc = "Whose it is: whoever made it, until they hand it to someone else (PUT /libraries/{libraryId}/projects/{projectId}/owner). In a project that is not private, the library's owners and admins can do what its owner can."

// checkedOutByDoc says what a file's check-out is, for the API reference.
const checkedOutByDoc = "Who has the file checked out, or null while nobody does. While someone does, only they add a version of it, delete it or delete its versions; anyone may still read, download, rename, move and link it. Check it out with your own user ID and in with null; an owner or admin may release someone else's check-out with null, and they are told. POST /libraries/{libraryId}/files/{fileId}/check-out and /check-in do the same."

// movedToDoc says what a space's moved_to_id is, for the API reference.
const movedToDoc = "The series' compendium that this project compendium became, or for notes the series' notes; null otherwise. Set it, while the project is in that series, to move every page there with what is under it, its comments, files and versions; what is still sent for this space then goes there too. The pages stay with the series if the project leaves it: this is null again, and the project gets a space link to that compendium."

// pageSpaceDoc says how a page's space goes with its parent's.
const pageSpaceDoc = "The space it is in, whose project or series says who sees it. A page under another is always in that page's space: to move a page set parent_id, and for the top of a space set space_id with parent_id null. Everything under it goes along."

// fieldValueDoc says what a page's field may hold.
const fieldValueDoc = "What it says, or empty. By kind: short_text, date and choice are one line of 500 characters at most (a date is as the story writes it, and a choice may be one the template no longer has); long_text is any text; number is digits, with a point before decimals; link is the ID of a page you can see, whose title is never part of it; picture is the ID of one of the page's own files."

// lockedByDoc says what a page's lock is, for the API reference.
const lockedByDoc = "Who locked the page, or null while it is not locked. While it is locked nobody changes its title, text, font, place or files, deletes it, or comments on it; anyone who may edit the page may lock it (with their own user ID) or unlock it (with null)."

// commentBodyDoc says what a comment's body is.
const commentBodyDoc = "The comment as Markdown, read as GitHub reads comments: a line break is a line break, and HTML shows as the words typed. It may hold headings, bold, italic, strikethrough, code, links, lists, checklists (- [ ] and - [x]), quotes and code blocks. A mention is @[Name](user:<user ID>), which tells that person; a link to an address in the app with ?section=<section ID> or ?page=<page ID> refers to that section or page. The app writes section or page as its words and shows the title now, only to those who can open it. An image shows only when it is one of the page's own files, ![words](/api/v1/libraries/<library ID>/attachments/<attachment ID>/file); any other stays as the words written."

// themeBodyDoc says what a library theme's body is.
const themeBodyDoc = "The theme document, as GET /me/themes gives a person's own: a built-in base and the tokens it changes. It is checked as strictly as a person's own theme is; its id and name are the app's to replace with the row's."

// MaxThemeBytes bounds a library theme's body, as a person's own.
const MaxThemeBytes = accounts.MaxThemeBytes

// sortKeyDoc explains every sort_key.
const sortKeyDoc = "Orders rows in their list: a fractional key (web/src/lib/sync/sortkey.ts) compared byte by byte. On create, leave it out to put the row after every other row of its kind."

var palette = []string{"red", "orange", "amber", "yellow", "lime", "green", "teal", "cyan", "blue", "indigo", "purple", "pink"}

// What a project is, and how far along it is; web/src/lib/sync/entities.ts
// has the same lists.
var (
	projectTypes    = []string{"novel", "novella", "short_story", "collection", "memoir", "nonfiction", "essay", "poetry", "screenplay", "stage_play", "comic", "other"}
	projectStatuses = []string{"idea", "planning", "drafting", "revising", "finished", "published"}
)

// sectionKinds are what a section is in its project's tree, and
// sectionRoles which piece of front or back matter it is, or that a chapter
// is a prologue, say; ” for any other section.
var (
	sectionKinds = []string{"part", "chapter", "scene", "matter"}
	sectionRoles = []string{"", "title-page", "copyright", "dedication", "epigraph", "contents", "foreword", "preface", "introduction",
		"prologue", "interlude", "epilogue", "afterword", "acknowledgments", "about-author", "also-by", "other"}
)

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
	// Books that belong together. Guests see only the projects given to
	// them, so not the series, whose name says what else there is.
	"series": {
		name: "series", table: "series",
		fields: []field{
			{name: "name", kind: kString, required: true, min: 1, max: 200},
			{name: "description", kind: kText, max: 10_000, def: ""},
			{name: "sort_key", kind: kString, required: true, min: 1, max: 64, check: validateKey, doc: sortKeyDoc},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	},
	"project": {
		name: "project", table: "projects", projectOf: "id", part: authz.Text,
		fields: []field{
			{name: "name", kind: kString, required: true, min: 1, max: 200, doc: "The working title."},
			{name: "subtitle", kind: kString, max: 300, def: ""},
			{name: "author_name", kind: kString, max: 200, def: "", doc: "The author as printed, a pen name if there is one."},
			{name: "type", kind: kEnum, required: true, enum: projectTypes, doc: "What kind of work it is."},
			{name: "status", kind: kEnum, enum: projectStatuses, def: "drafting", doc: "How far along it is."},
			{name: "language", kind: kString, max: 35, def: "en-US", check: checkLanguage, doc: "The language it is written in, as a BCP 47 tag such as en-US, or empty."},
			{name: "description", kind: kText, max: 10_000, def: ""},
			{name: "color", kind: kEnum, enum: palette, def: "blue"},
			{name: "series_id", kind: kRef, ref: "series", nullable: true, doc: "The series it is part of, or null. A series in the trash can't be given."},
			{name: "series_number", kind: kString, max: 20, def: "", doc: "Its place in the series, as text, such as 2 or 2.5."},
			{name: "sort_key", kind: kString, required: true, min: 1, max: 64, check: validateKey, doc: sortKeyDoc},
			{name: "archived_at", kind: kTime, nullable: true},
			{name: "owner_id", kind: kUser, nullable: true, serverSet: true, doc: ownerDoc},
			{name: "private", kind: kBool, serverSet: true, def: false, doc: "Whether it is hidden from everyone in the library who is not in it themselves."},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	},
	// A project's parts, chapters, scenes, and front and back matter, in one
	// tree (sections.go).
	"section": {
		name: "section", table: "sections", projectOf: "project_id", part: authz.Text, bodyOnly: authz.Words,
		fields: []field{
			// Fixed: a section whose project changed would reach people who
			// never had what hangs off it.
			{name: "project_id", kind: kRef, ref: "project", required: true, immutable: true},
			{name: "parent_id", kind: kRef, ref: "section", nullable: true, doc: "The section it is in, in the same project, or null at the top. Sections go six deep at most, the top one counted."},
			{name: "kind", kind: kEnum, required: true, enum: sectionKinds, doc: "What it is: a part, a chapter, a scene, or matter (front or back matter)."},
			{name: "role", kind: kEnum, enum: sectionRoles, def: "", doc: "What it is there for, when that has a name of its own: which piece of front or back matter it is, or for a chapter outside the numbering, a prologue or epilogue. Empty for any other section."},
			{name: "title", kind: kString, max: 300, def: ""},
			{name: "synopsis", kind: kText, max: 10_000, def: ""},
			{name: "body", kind: kText, max: 1_000_000, def: "", doc: sectionBodyDoc},
			{name: "numbered", kind: kBool, def: true, doc: "Whether a chapter or part takes a number in the book."},
			{name: "included", kind: kBool, def: true, doc: "Whether it goes into the finished work."},
			{name: "sort_key", kind: kString, required: true, min: 1, max: 64, check: validateKey, doc: sortKeyDoc},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	},
	"section_update": {
		name: "section_update", table: "section_updates", parent: "section_id", parentEntity: "section", level: authz.Words, quiet: true, internal: true,
		fields: []field{
			{name: "section_id", kind: kRef, ref: "section", required: true, immutable: true},
			// One Yjs update (version 1) to the section's text, as base64. About
			// 3 MB at most, which a document merged into one row stays under.
			{name: "data", kind: kText, required: true, immutable: true, min: 1, max: maxRowChars, check: validUpdate},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	},
	// A tree of pages: a project's or a series' bible or notes (spaces.go).
	// Its ID is worked out from its owner and its kind (workedids.go).
	"space": {
		name: "space", table: "spaces", projectOf: "project_id", part: authz.Notes, partBy: "kind", partOf: []partFor{{"bible", authz.Bible}},
		fields: []field{
			{name: "kind", kind: kEnum, required: true, immutable: true, enum: spaceKinds, doc: "What its pages are: a compendium, the project's or the series' (bible), or notes."},
			{name: "project_id", kind: kRef, ref: "project", nullable: true, immutable: true, doc: "The project it is for. It has this or series_id."},
			{name: "series_id", kind: kRef, ref: "series", nullable: true, immutable: true, doc: "The series it is for; guests never see its pages. It has this or project_id."},
			{name: "name", kind: kString, max: 200, def: "", doc: "A name of its own, or empty to go by its kind."},
			{name: "moved_to_id", kind: kRef, ref: "space", nullable: true, doc: movedToDoc},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	},
	// Another project or series that uses a bible. It is for the app to show
	// the bible there; who sees the pages stays as it is, so guests, who
	// might see one end of it, are not told of it.
	"space_link": {
		name: "space_link", table: "space_links", projectOf: "project_id", part: authz.Series,
		fields: []field{
			{name: "space_id", kind: kRef, ref: "space", required: true, immutable: true, doc: "The compendium that is used."},
			{name: "project_id", kind: kRef, ref: "project", nullable: true, immutable: true, doc: "The project that uses it. It has this or series_id."},
			{name: "series_id", kind: kRef, ref: "series", nullable: true, immutable: true, doc: "The series that uses it. It has this or project_id."},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	},
	// What a new page can start from. A page made from one has its fields
	// and text for its own, so changing a template changes no page.
	"page_template": {
		name: "page_template", table: "page_templates",
		fields: []field{
			{name: "name", kind: kString, required: true, min: 1, max: 200},
			{name: "color", kind: kEnum, enum: palette, def: "blue"},
			{name: "recognized", kind: kBool, def: false, doc: "Whether the names of its pages are picked out in the text of the books, for a page that does not say itself."},
			{name: "fields", kind: kJSON, max: 100_000, def: []any{}, shape: templateFieldsShape, schema: templateFieldsSchema,
				doc: "The fields a page made from it starts with, in order."},
			{name: "body", kind: kText, max: 100_000, def: "", doc: "The Markdown a page made from it starts with."},
			{name: "sort_key", kind: kString, required: true, min: 1, max: 64, check: validateKey, doc: sortKeyDoc},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	},
	"page": {
		name: "page", table: "pages", parent: "space_id", parentEntity: "space",
		fields: []field{
			// settlePage keeps the two together, and followMoves takes the
			// pages under one that moves along.
			{name: "space_id", kind: kRef, ref: "space", required: true, doc: pageSpaceDoc},
			{name: "parent_id", kind: kRef, ref: "page", nullable: true, doc: "The page it is under, in the same space, or null at the top."},
			{name: "template_id", kind: kRef, ref: "page_template", nullable: true, doc: "The template it was made from or goes by, or null. Changing it changes nothing else of the page."},
			{name: "title", kind: kString, max: 200, def: ""},
			{name: "body", kind: kText, max: 1_000_000, def: "", doc: pageBodyDoc},
			{name: "aliases", kind: kJSON, max: 50_000, def: []any{}, shape: aliasesShape, schema: aliasesSchema, doc: "Other names for what the page is about, picked out in the text of the books as its title is."},
			{name: "recognized", kind: kBool, nullable: true, doc: "Whether its title and other names are picked out in the text of the books; null goes by its template, and is no for a page without one."},
			{name: "picture_id", kind: kRef, ref: "page_attachment", nullable: true, doc: "Its picture, one of the page's own files, or null."},
			{name: "sort_key", kind: kString, required: true, min: 1, max: 64, check: validateKey, doc: sortKeyDoc},
			{name: "deleted_at", kind: kTime, nullable: true},
			// A lock against accidents, not a permission (locks.go).
			{name: "locked_by", kind: kSelf, nullable: true, doc: lockedByDoc},
			{name: "locked_at", kind: kTime, nullable: true, doc: "When the page was locked, or null while it is not. The server sets it when locked_by comes to name someone, and clears it with the lock; a time a write gives is not taken."},
		},
	},
	// A field on a page, a row each, so that two people filling in different
	// ones both keep their words. It has its name and kind itself: a guest
	// has no templates to read them from, and a template may change or lose
	// the field.
	"page_field": {
		name: "page_field", table: "page_fields", parent: "page_id", parentEntity: "page",
		fields: []field{
			{name: "page_id", kind: kRef, ref: "page", required: true, immutable: true},
			{name: "field_id", kind: kString, nullable: true, immutable: true, max: 64, check: validID, doc: "The id of the template's field it is, or null for a field of the page's own."},
			{name: "name", kind: kString, required: true, min: 1, max: 200, doc: "What it is called, as the template called it when the page got it."},
			{name: "kind", kind: kEnum, required: true, immutable: true, enum: fieldKinds, doc: "What it holds."},
			{name: "value", kind: kText, max: 20_000, def: "", doc: fieldValueDoc},
			{name: "sort_key", kind: kString, required: true, min: 1, max: 64, check: validateKey, doc: sortKeyDoc},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	},
	"page_update": {
		name: "page_update", table: "page_updates", parent: "page_id", parentEntity: "page", quiet: true, internal: true,
		fields: []field{
			{name: "page_id", kind: kRef, ref: "page", required: true, immutable: true},
			// One Yjs update to the page's body, as a section_update's data is.
			{name: "data", kind: kText, required: true, immutable: true, min: 1, max: maxRowChars, check: validUpdate},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	}, // Comments pinned to text in a page. A thread is where they are pinned and
	// whether they are resolved; anyone who can comment may change that.
	"page_thread": {
		name: "page_thread", table: "page_threads", parent: "page_id", parentEntity: "page", level: authz.Comment,
		fields: []field{
			{name: "page_id", kind: kRef, ref: "page", required: true, immutable: true},
			{name: "created_by", kind: kSelf, required: true, immutable: true},
			{name: "quote", kind: kText, required: true, immutable: true, max: 2_000,
				doc: "The words the thread was pinned to when it was made. It goes back to them if its pin stops resolving. Empty (with an empty anchor) for a thread on the page as a whole, pinned to no words."},
			{name: "anchor", kind: kString, immutable: true, max: 2_000, def: "",
				doc: "Where the thread is pinned: positions in the page's live document, which only the app reads. Empty pins it by its quote."},
			{name: "resolved_at", kind: kTime, nullable: true},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	}, "page_comment": {
		name: "page_comment", table: "page_comments", parent: "page_id", parentEntity: "page", level: authz.Comment, owner: "author_id",
		fields: []field{
			{name: "page_id", kind: kRef, ref: "page", required: true, immutable: true},
			{name: "thread_id", kind: kRef, ref: "page_thread", required: true, immutable: true},
			{name: "author_id", kind: kSelf, required: true, immutable: true},
			{name: "body", kind: kText, required: true, min: 1, max: 20_000, doc: commentBodyDoc},
			{name: "edited_at", kind: kTime, nullable: true},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	}, // A drawing in a page. The page's document holds a block naming
	// it, and its shapes are rows of their own, so two people editing
	// different shapes keep both.
	"page_drawing": {
		name: "page_drawing", table: "page_drawings", parent: "page_id", parentEntity: "page",
		fields: []field{
			{name: "page_id", kind: kRef, ref: "page", required: true, immutable: true},
			{name: "name", kind: kString, max: 200, def: ""},
			{name: "grid", kind: kBool, def: true, doc: "Whether the editor shows its dot grid."},
			{name: "snap", kind: kBool, def: true, doc: "Whether shapes snap to the grid and to each other as they move."},
			{name: "made_by", kind: kSelf, required: true, immutable: true},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	}, "drawing_shape": {
		name: "drawing_shape", table: "drawing_shapes", parent: "page_id", parentEntity: "page",
		fields: []field{
			{name: "page_id", kind: kRef, ref: "page", required: true, immutable: true},
			{name: "drawing_id", kind: kRef, ref: "page_drawing", required: true, immutable: true},
			{name: "kind", kind: kEnum, required: true, immutable: true, enum: shapeKinds},
			{name: "box", kind: kJSON, required: true, max: 200, shape: boxShape, schema: boxSchema,
				doc: `Where the shape is, in the drawing's own pixels: {"x", "y", "w", "h"}, numbers, x and y its top left. A line's or arrow's box holds its points.`},
			{name: "points", kind: kJSON, nullable: true, max: 200_000, shape: pointsShape, schema: pointsSchema,
				doc: "A pen stroke's points, or a line's or arrow's ends when they are not on a shape: [[x, y], ...], in the drawing's pixels."},
			{name: "text", kind: kText, max: 2_000, def: ""},
			{name: "style", kind: kJSON, max: 2_000, def: map[string]any{}, shape: drawingStyleShape, schema: drawingStyleSchema,
				doc: `How it looks, each part optional: fill and stroke (names of theme colors), rounded, bold and italic (true or false), size ("s", "m" or "l"), route ("straight", "elbow" or "curved"), start and end (arrowheads: "none" or "arrow"), dash ("solid", "dashed" or "dotted"), fromSide and toSide ("top", "right", "bottom" or "left").`},
			{name: "from_id", kind: kRef, ref: "drawing_shape", nullable: true, doc: "The shape a line or arrow starts on, which it follows."},
			{name: "to_id", kind: kRef, ref: "drawing_shape", nullable: true, doc: "The shape a line or arrow ends on, which it follows."},
			{name: "image_id", kind: kRef, ref: "page_attachment", nullable: true, doc: "The page's file a picture shows."},
			{name: "sort_key", kind: kString, required: true, min: 1, max: 64, check: validateKey, doc: "Which shapes are drawn over which: higher keys over lower ones. " + sortKeyDoc},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	}, // Files (files.go): a library's folders and files and each project's,
	// in one tree. project_id null is Library Files, which guests never
	// see; a project's are its Files tab. A folder's parent and a file's
	// folder are in the same project.
	"folder": {
		name: "folder", table: "folders", projectOf: "project_id", part: authz.Notes,
		fields: []field{
			{name: "project_id", kind: kRef, ref: "project", nullable: true,
				doc: "The project whose Files tab holds the folder, or null for Library Files. Moving a folder to another project moves what it holds too: set theirs as well, the folder first."},
			{name: "parent_id", kind: kRef, ref: "folder", nullable: true, doc: "The folder it is in, in the same project, or null for the top of its project's files or of Library Files."},
			{name: "name", kind: kString, required: true, min: 1, max: 255, check: checkFileName},
			{name: "made_by", kind: kSelf, required: true, immutable: true},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	},
	"file": {
		name: "file", table: "files", projectOf: "project_id", part: authz.Notes, partBy: "in_text", partOf: []partFor{{true, authz.Text}}, serverCreated: true,
		fields: []field{
			{name: "project_id", kind: kRef, ref: "project", nullable: true, doc: "The project whose Files tab holds the file, or null for Library Files."},
			{name: "folder_id", kind: kRef, ref: "folder", nullable: true, doc: "The folder it is in, in the same project, or null for the top."},
			{name: "name", kind: kString, required: true, min: 1, max: 255, check: checkFileName},
			{name: "uploaded_by", kind: kSelf, required: true, immutable: true},
			{name: "in_text", kind: kBool, serverSet: true, def: false, doc: "Whether it is a picture shown in the text of its project, which everyone who reads the text sees. The project's other files are for its owner and co-authors."},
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
	// A file a page links to, which shows its newest version.
	"page_file": {
		name: "page_file", table: "page_files", parent: "page_id", parentEntity: "page",
		fields: []field{
			{name: "page_id", kind: kRef, ref: "page", required: true, immutable: true},
			{name: "file_id", kind: kRef, ref: "file", required: true, immutable: true},
			{name: "added_by", kind: kSelf, required: true, immutable: true},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	}, // A file uploaded to a page.
	"page_attachment": {
		name: "page_attachment", table: "page_attachments", parent: "page_id", parentEntity: "page", serverCreated: true,
		fields: []field{
			{name: "page_id", kind: kRef, ref: "page", required: true, immutable: true},
			{name: "filename", kind: kString, required: true, min: 1, max: 255},
			{name: "mime", kind: kString, required: true, serverSet: true, min: 1, max: 255},
			{name: "size", kind: kInt, required: true, serverSet: true},
			{name: "storage_key", kind: kString, required: true, serverSet: true, min: 1, max: 255},
			{name: "uploaded_by", kind: kSelf, required: true, immutable: true},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	},
	// A quick note, for whoever wrote it alone.
	"jot": {
		name: "jot", table: "jots", privateTo: "created_by",
		fields: []field{
			{name: "project_id", kind: kRef, ref: "project", nullable: true, doc: "The project it is about, or null. It is no less private for that."},
			{name: "created_by", kind: kSelf, required: true, immutable: true},
			{name: "body", kind: kText, required: true, min: 1, max: 20_000, doc: "The note, as Markdown."},
			{name: "sort_key", kind: kString, required: true, min: 1, max: 64, check: validateKey, doc: sortKeyDoc},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	},
	// A word the spell checker accepts, in a person's own list, a project's
	// or a series'.
	"dictionary_word": {
		name: "dictionary_word", table: "dictionary_words", projectOf: "project_id", part: authz.Bible, privateTo: "user_id",
		fields: []field{
			{name: "user_id", kind: kSelf, nullable: true, immutable: true, doc: "You, for a word in your own list, which nobody else sees; or null. It has exactly one of this, project_id and series_id."},
			{name: "project_id", kind: kRef, ref: "project", nullable: true, immutable: true, doc: "The project whose list it is in, or null."},
			{name: "series_id", kind: kRef, ref: "series", nullable: true, immutable: true, doc: "The series whose list it is in, or null."},
			{name: "word", kind: kString, required: true, immutable: true, min: 1, max: 100, check: oneLine, doc: "The word, exactly as it is accepted: Mara and mara are two words."},
			{name: "ignored", kind: kBool, def: false, doc: "true for a word to pass over everywhere rather than one to learn: its plural and possessive are not accepted with it."},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	},
	// A whole book as it was at one moment, under a name (drafts.go). What
	// is in it does not sync, and cannot be changed.
	"draft": {
		name: "draft", table: "drafts", projectOf: "project_id", part: authz.Desk, serverCreated: true,
		fields: []field{
			{name: "project_id", kind: kRef, ref: "project", required: true, immutable: true},
			{name: "name", kind: kString, required: true, min: 1, max: 200},
			{name: "note", kind: kText, max: 10_000, def: ""},
			{name: "created_by", kind: kSelf, required: true, immutable: true},
			{name: "made_at", kind: kTime, required: true, serverSet: true, doc: "When the text was as it is in the draft: when it was frozen, which on a device without a connection may be long before the draft came."},
			{name: "words", kind: kInt, required: true, serverSet: true, doc: "The words in it, without front and back matter and what is left out of the finished work."},
			{name: "sections", kind: kInt, required: true, serverSet: true, doc: "How many sections it has."},
			{name: "book", kind: kJSON, required: true, serverSet: true, max: 10_000, schema: draftBookSchema, doc: "What the title page said then."},
			{name: "automatic", kind: kBool, serverSet: true, def: false, doc: "Whether the server made it, of the text as it was just before another draft was restored."},
			{name: "deleted_at", kind: kTime, nullable: true},
		},
	},
	"library_theme": {
		name: "library_theme", table: "library_themes", libraryWide: true, adminsOnly: true,
		fields: []field{
			{name: "name", kind: kString, required: true, min: 1, max: 60},
			{name: "body", kind: kJSON, required: true, max: MaxThemeBytes, shape: themeShape,
				schema: []string{"type: object"}, doc: themeBodyDoc},
			{name: "source_id", kind: kString, nullable: true, max: 64, check: validID,
				doc: "The id of the publisher's own theme this is a copy of (GET /me/themes), for updating it from that theme again; null when it has none."},
			{name: "suggested_at", kind: kTime, nullable: true,
				doc: "When it was suggested to everyone. The library suggests one theme at a time: the one suggested last. Null when it is not suggested."},
			{name: "published_by", kind: kSelf, nullable: true, doc: "Who published it, or updated it, last."},
			{name: "published_at", kind: kTime, nullable: true, doc: "When it was published, or updated, last."},
			{name: "sort_key", kind: kString, required: true, min: 1, max: 64, check: validateKey, doc: sortKeyDoc},
			{name: "deleted_at", kind: kTime, nullable: true, doc: "When it was unpublished."},
		},
	},
}

// syncOrder is the order bootstrap reads entities in: parents first.
var syncOrder = []string{"series", "project", "section", "section_update", "space", "space_link", "page_template", "page", "page_update",
	"page_thread", "page_comment", "page_attachment", "page_field", "page_drawing", "drawing_shape", "folder", "file", "file_version", "page_file",
	"jot", "dictionary_word", "draft", "library_theme"}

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
