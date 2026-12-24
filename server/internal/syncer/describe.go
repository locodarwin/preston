package syncer

import (
	"slices"
	"strings"
)

// EntityInfo describes a synced entity for what is generated from the
// registry (httpapi/restgen: the REST endpoints in shared/openapi.yaml)
// and for tests.
type EntityInfo struct {
	Name string // "note_thread"
	// Type is the Go and schema name ("NoteThread"); Collection is the
	// path segment ("note-threads") and Plural its Go form
	// ("NoteThreads").
	Type, Collection, Plural string
	// Doc says what the entity is, for the API reference.
	Doc    string
	Fields []FieldInfo
	// Worked are what a row says besides its fields, worked out as the API
	// answers: read only, and never synced (a note's name).
	Worked []FieldInfo
	// MadeFrom says what a row's ID is worked out from (workedids.go), for
	// people; a POST then makes the row or brings it back. MayBeDrawn says
	// some of its rows have an ID that is drawn instead.
	MadeFrom   string
	MayBeDrawn bool
	// Filters are the fields a list can be filtered on.
	Filters []string
	// Searched says that a list can be searched too (SearchParams).
	Searched bool
	// ServerCreated rows are made by the server only (attachments, by an
	// upload).
	ServerCreated bool
	// Parent names the field holding the row this one hangs off.
	Parent string
	// InTrash rows are listed in the trash while they are deleted.
	InTrash bool
	// NotebookWide rows are seen by every member.
	NotebookWide bool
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
	"subnotebook": "subnotebooks", "note_template": "note-templates", "note": "notes", "note_field": "note-fields",
	"note_thread": "note-threads", "note_comment": "note-comments", "note_attachment": "note-attachments",
	"note_drawing": "note-drawings", "drawing_shape": "drawing-shapes",
	"folder": "folders", "file": "files", "file_version": "file-versions", "note_file": "note-files",
	"dictionary_word": "dictionary-words", "saved_search": "saved-searches", "favorite": "favorites", "notebook_theme": "notebook-themes",
}

// linksDoc says what a link between notes is, for a body.
const linksDoc = "A link whose address in the app has ?note=<id> refers to that note; when it is renamed, links whose words were its old name take the new one."

// entityDocs say what each entity is, for the API reference.
var entityDocs = map[string]string{
	"subnotebook":   "A subnotebook: what notes and files are filed in. Whoever makes one owns it (owner_id); its owner and private change with PUT .../subnotebooks/{subnotebookId}/owner and .../private. In a subnotebook that is not private the notebook's members are editors, and its owners and admins can do what the subnotebook's owner can. Everyone else, and in a private one everyone but its owner, has the role they were given in it: editor, commenter or reader (GET .../subnotebooks/{subnotebookId}/people). An editor changes anything in it, a commenter reads and comments, and a reader reads. A row the caller is not shown is answered as one that does not exist.",
	"note_template": "What a new note can start from, such as a meeting or a recipe: fields, text and tags. A note keeps its own copy of them, so changing or deleting a template changes no note. Every notebook starts with five; a notebook holds 200 at most. For members; guests don't see them.",
	"note": "A note: in a subnotebook, for whoever is in that subnotebook, or in your own Unfiled (subnotebook_id null), which nobody else sees. A note with a parent_id is under that note, in the same place; without one it is at the top. Moving a note takes everything under it and on it along, its history too, and changes who sees all of it. A note someone else has in their Unfiled is answered as one that does not exist. Deleting a note does not delete its notes under it: delete them too.\n\n" +
		"body is Markdown, written as the editor writes it (checklists, tables, images, and boxes as > [!NOTE]); a write replaces it whole and is kept as a version of its own in the note's history (GET .../notes/{noteId}/versions). " + linksDoc + " An image of a file attached to the note is ![name](/api/v1/notebooks/<notebookId>/attachments/<attachmentId>/file).",
	"notebook_theme":  "A theme the notebook offers everyone in it, guests too, as the app's Settings, Notebook themes shows them: nobody is switched to one. Owners and admins publish, change and unpublish them (set deleted_at); a notebook offers 10 at most.",
	"note_thread":     "Comments pinned to some words of a note, or to the whole note. Commenters, editors and owners can comment and can resolve or reopen a thread; readers see them. Only the subnotebook's owner can delete one that holds other people's comments.",
	"note_comment":    "A comment in a thread on a note. Only its author changes it; the subnotebook's owner may delete it.",
	"note_field":      "A field on a note and what it says, a row each, so that two people filling in different ones both keep their words. One of a template's has its field_id, and an ID made from the note and that; one of the note's own has none, and any ID. It has its own name and kind, and stays as it is when the template changes. A note holds 200 at most.",
	"dictionary_word": "A word the spell checker accepts: in your own list, which nobody else sees; in a subnotebook's, for whoever is in it; or in the notebook's, for its members. Its ID is made from the list and the word, compared exactly, so adding a word again answers with the one there, brought back if it was deleted.",
	"saved_search":    "A search you keep under a name of yours, which the app shows in its left pane. Nobody else sees it. To run it, ask GET .../notes for its query and filters.",
	"favorite":        "A note or a subnotebook you keep at hand, which the app shows at the top of its left pane. Nobody else sees which. Its ID is made from you and what it is, so adding one again answers with the one there, brought back if it was removed. One whose note or subnotebook is gone, or no longer yours to see, stays and shows nowhere.",
	"note_drawing":    "A drawing in a note, which the note's body names with <!-- preston:drawing <id> --> and a picture of it. Its shapes are drawing_shape rows. A note holds 50 drawings at most.",
	"drawing_shape":   "A shape of a drawing: a box, another plain shape, text, sticky note, line, arrow, pen stroke, path or picture, with its place, words and look. A group and a layer are rows too: what is in one names it in its style, as in. A line or arrow on shapes names them in from_id and to_id and follows them. Shapes are drawn in sort_key order among those in the same group or layer, and layers in theirs. A drawing holds 2,000 at most, groups and layers among them.",
	"folder":          "A folder in Files: with subnotebook_id, in that subnotebook's files (its Files tab), for whoever is in the subnotebook; without, in Notebook Files, which guests do not see. A subnotebook's editors change them. Deleting a folder does not delete what it holds: delete that too.",
	"file":            "A file in Files, for whoever is in its subnotebook, or in Notebook Files for the notebook's members, in a folder or at the top of a subnotebook's files or Notebook Files. A subnotebook's editors change them. Its bytes are its versions; the newest one not deleted is the one it shows. Upload a file with POST /notebooks/{notebookId}/file-uploads and a new version with POST /notebooks/{notebookId}/files/{fileId}/versions; rename, move or delete it here. To move it to another subnotebook's files, set subnotebook_id and a folder_id there (or null) together. While someone has it checked out (checked_out_by), only they add a version, delete it or delete its versions: see POST /notebooks/{notebookId}/files/{fileId}/check-out and /check-in.",
	"file_version":    "One upload of a file's bytes. Fetch them from /notebooks/{notebookId}/file-versions/{fileVersionId}/file. Deleting a version frees its room; a file keeps at least one.",
	"note_file":       "A file in Files that a note links to; the note shows the file's newest version, to those who see the file. The link goes along when the note moves, and the file stays where it is. Its ID is made from the pair, so adding the same file again brings back the same row.",
	"note_attachment": "A file on a note. Upload one with POST /notebooks/{notebookId}/notes/{noteId}/attachments, and fetch its bytes from /notebooks/{notebookId}/attachments/{attachmentId}/file.",
}

// camel turns "note-threads" or "note_thread" into "NoteThreads" or
// "NoteThread".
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
			NotebookWide: e.notebookWide, InTrash: slices.Contains(inTrash, name), Searched: name == "note",
		}
		if w, ok := workedIDs[name]; ok {
			info.MadeFrom, info.MayBeDrawn = w.from, w.mayBeDrawn
		}
		for i := range e.worked {
			f := &e.worked[i]
			info.Worked = append(info.Worked, FieldInfo{Name: f.name, Kind: kindNames[f.kind], Doc: f.doc})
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
