package syncer

import (
	"slices"
	"strings"
)

// EntityInfo describes a synced entity for what is generated from the
// registry (httpapi/restgen: the REST endpoints in shared/openapi.yaml)
// and for tests.
type EntityInfo struct {
	Name string // "page_thread"
	// Type is the Go and schema name ("PageThread"); Collection is the
	// path segment ("page-threads") and Plural its Go form
	// ("PageThreads").
	Type, Collection, Plural string
	// Doc says what the entity is, for the API reference.
	Doc    string
	Fields []FieldInfo
	// MadeFrom says what a row's ID is worked out from (workedids.go), for
	// people; a POST then makes the row or brings it back. MayBeDrawn says
	// some of its rows have an ID that is drawn instead.
	MadeFrom   string
	MayBeDrawn bool
	// Filters are the fields a list can be filtered on.
	Filters []string
	// ServerCreated rows are made by the server only (attachments, by an
	// upload).
	ServerCreated bool
	// Parent names the field holding the row this one hangs off.
	Parent string
	// InTrash rows are listed in the trash while they are deleted.
	InTrash bool
	// LibraryWide rows are seen by every member.
	LibraryWide bool
	// Owner names the field holding who alone may change the row.
	Owner string
}

// FieldInfo describes one field.
type FieldInfo struct {
	Name string
	// Kind is the field's kind: string, text, enum, time, ref, bool, int,
	// self, json or user.
	Kind                                     string
	Required, Nullable, Immutable, ServerSet bool
	Min, Max                                 int
	Enum                                     []string
	Ref                                      string // the entity a ref points at
	// Default is the value a REST create fills in, when HasDefault.
	Default    any
	HasDefault bool
	Doc        string
	// Schema is a json field's shape for the API reference: lines of
	// OpenAPI under the property ("type: object"). Empty is any JSON.
	Schema []string
}

var kindNames = map[kind]string{
	kString: "string", kText: "text", kEnum: "enum", kTime: "time", kRef: "ref", kBool: "bool",
	kInt: "int", kSelf: "self", kJSON: "json", kUser: "user",
}

// collections are the entities' REST path segments.
var collections = map[string]string{
	"series": "series", "project": "projects", "section": "sections",
	"space": "spaces", "space_link": "space-links", "page_template": "page-templates", "page": "pages", "page_field": "page-fields",
	"jot": "jots", "dictionary_word": "dictionary-words",
	"page_thread": "page-threads", "page_comment": "page-comments",
	"page_attachment": "page-attachments", "page_drawing": "page-drawings", "drawing_shape": "drawing-shapes",
	"folder": "folders", "file": "files", "file_version": "file-versions", "page_file": "page-files", "library_theme": "library-themes",
	"draft": "drafts",
}

// linksDoc says what a link between sections and pages is, for a body.
const linksDoc = "A link whose address in the app has ?section=<id> or ?page=<id> refers to that section or page; when it is renamed, links whose text was its old name take the new one."

// entityDocs say what each entity is, for the API reference.
var entityDocs = map[string]string{
	"series":  "A series: projects that belong together. A project names its series in series_id. Guests don't see series. Deleting one leaves its projects where they are.",
	"project": "A project: one piece of work, such as a novel or an essay, whose text is its sections. Whoever makes one owns it (owner_id); its owner and private change with PUT .../projects/{projectId}/owner and .../private. In a project that is not private the library's members are co-authors, and its owners and admins can do what the project's owner can. Everyone else, and in a private one everyone but its owner, has the role they were given in it: co_author, editor, commenter or reader (GET .../projects/{projectId}/people). A row the caller's role does not show them is answered as one that does not exist.",
	"section": "A section of a project: a part, a chapter, a scene, or a piece of front or back matter. Sections make one tree in each project, six deep at most, in sort_key order under each parent_id. Deleting a section does not delete the sections in it: delete them too.\n\n" +
		"body is Markdown, written as the editor writes it; a write replaces it whole and is kept as a version of its own in the section's history (GET .../sections/{sectionId}/versions). " + linksDoc,
	"space": "A tree of pages: the compendium or the notes of a project or a series. Each has one of each kind at most; its ID is made from the owner's ID and the kind, so making one that is there answers with it. A project's compendium is for its co-authors and editors, who may comment on it, and its notes are for its co-authors; those of a series are for the library's members. A deleted space's pages come back with it.\n\n" +
		"A project compendium becomes the series' when its project joins a series: make the series' space, if it has none, and set moved_to_id on the project's to it. Every page moves, beside any the series has already.",
	"space_link":    "Another project or series that uses a compendium as well as whose it is, but never that of a private project. The app shows the compendium there too; it lets nobody see a page they could not see before, and guests don't see these. Its ID is made from the compendium and who uses it.",
	"page_template": "What a new page can start from, such as a character or a place: fields and text. A page keeps its own copy of both, so changing or deleting a template changes no page. Every library starts with six; a library holds 200 at most. For members; guests don't see them.",
	"page": "A page of a compendium or of notes, in a space: whoever sees the space sees it. A page with a parent_id is under that page, in the same space; without one it is in the space's top list. Moving a page takes everything under it along. Deleting a page does not delete its subpages: delete them too.\n\n" +
		"body is Markdown, written as the editor writes it (checklists, tables, images, and boxes as > [!NOTE]); a write replaces it whole and is kept as a version of its own in the page's history (GET .../pages/{pageId}/versions). " + linksDoc + " An image of a file attached to the page is ![name](/api/v1/libraries/<libraryId>/attachments/<attachmentId>/file).",
	"library_theme":   "A theme the library offers everyone in it, guests too, as the app's Settings, Library themes shows them: nobody is switched to one. Owners and admins publish, change and unpublish them (set deleted_at); a library offers 10 at most.",
	"page_thread":     "Comments pinned to some words of a page. Anyone who can read the page can comment and can resolve or reopen a thread. Only the project's owner can delete one that holds other people's comments, or in a series the library's owners and admins.",
	"page_comment":    "A comment in a thread on a page. Only its author changes it; the project's owner may delete it, or in a series the library's owners and admins.",
	"page_field":      "A field on a page and what it says, a row each, so that two people filling in different ones both keep their words. One of a template's has its field_id, and an ID made from the page and that; one of the page's own has none, and any ID. It has its own name and kind, and stays as it is when the template changes. A page holds 200 at most.",
	"jot":             "A quick note that nobody but whoever wrote it sees, owners and admins included.",
	"dictionary_word": "A word the spell checker accepts: in your own list, which nobody else sees, in a project's, for whoever sees its compendium, or in a series', for the library's members. Its ID is made from the list and the word, compared exactly, so adding a word again answers with the one there, brought back if it was deleted. A project's words stay with it whatever series it is in.",
	"page_drawing":    "A drawing in a page, which the page's body names with <!-- preston:drawing <id> --> and a picture of it. Its shapes are drawing_shape rows. A page holds 50 drawings at most.",
	"drawing_shape":   "A shape of a drawing: a box, ellipse, diamond, cylinder, text, sticky note, line, arrow, pen stroke or picture, with its place, words and look. A line or arrow on shapes names them in from_id and to_id and follows them. Shapes are drawn in sort_key order. A drawing holds 2,000 shapes at most.",
	"folder":          "A folder in Files: with project_id, in that project's files (its Files tab), which are for its co-authors; without, in Library Files, which guests do not see. Deleting a folder does not delete what it holds: delete that too.",
	"file":            "A file in Files, for the co-authors of its project, or in Library Files for the library's members, in a folder or at the top of a project's files or Library Files. Its bytes are its versions; the newest one not deleted is the one it shows. One shown as a picture in the text of a section (in_text, which the server sets) is seen by whoever reads the text. Upload a file with POST /libraries/{libraryId}/file-uploads and a new version with POST /libraries/{libraryId}/files/{fileId}/versions; rename, move or delete it here. To move it to another project's files, set project_id and a folder_id there (or null) together. While someone has it checked out (checked_out_by), only they add a version, delete it or delete its versions: see POST /libraries/{libraryId}/files/{fileId}/check-out and /check-in.",
	"file_version":    "One upload of a file's bytes. Fetch them from /libraries/{libraryId}/file-versions/{fileVersionId}/file. Deleting a version frees its room; a file keeps at least one.",
	"page_file":       "A file in Files that a page links to; the page shows the file's newest version. Its ID is made from the pair, so adding the same file again brings back the same row.",
	"draft":           "A named draft: a whole project's text as it was at one moment, which nothing changes from then on. Only its name, its note and whether it is in the trash can change. Editors and up see it; co-authors make, rename and restore drafts; the project's owner deletes them, and one stays in the trash for 30 days. Make one with POST /libraries/{libraryId}/projects/{projectId}/drafts, read what is in it with GET .../drafts/{draftId}/sections and .../texts, and make the project as it was in it with POST .../drafts/{draftId}/restore. A project holds 200 at most, those that a restore makes (automatic) not counted.",
	"page_attachment": "A file on a page. Upload one with POST /libraries/{libraryId}/pages/{pageId}/attachments, and fetch its bytes from /libraries/{libraryId}/attachments/{attachmentId}/file.",
}

// camel turns "page-threads" or "page_thread" into "PageThreads" or
// "PageThread".
func camel(s string) string {
	var b strings.Builder
	for _, part := range strings.FieldsFunc(s, func(r rune) bool { return r == '_' || r == '-' }) {
		b.WriteString(strings.ToUpper(part[:1]) + part[1:])
	}
	return b.String()
}

// Describe lists the synced entities in sync order.
func Describe() []EntityInfo {
	out := make([]EntityInfo, 0, len(syncOrder))
	for _, name := range syncOrder {
		e := entities[name]
		if e.internal {
			continue
		}
		info := EntityInfo{
			Name: name, Type: camel(name), Collection: collections[name], Plural: camel(collections[name]), Doc: entityDocs[name],
			ServerCreated: e.serverCreated, Parent: e.parent, Owner: e.owner,
			LibraryWide: e.libraryWide, InTrash: slices.Contains(inTrash, name),
		}
		if w, ok := workedIDs[name]; ok {
			info.MadeFrom, info.MayBeDrawn = w.from, w.mayBeDrawn
		}
		for i := range e.fields {
			f := &e.fields[i]
			fi := FieldInfo{
				Name: f.name, Kind: kindNames[f.kind], Required: f.required, Nullable: f.nullable,
				Immutable: f.immutable, ServerSet: f.serverSet, Min: f.min, Max: f.max, Enum: f.enum, Ref: f.ref, Doc: f.doc,
				Schema: f.schema,
			}
			fi.Default, fi.HasDefault = defaultOf(f)
			info.Fields = append(info.Fields, fi)
			if filterable(f) {
				info.Filters = append(info.Filters, f.name)
			}
		}
		out = append(out, info)
	}
	return out
}
