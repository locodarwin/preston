package syncer

// Preston's own export and import. An export is a folder of Markdown files, with their
// pictures and files beside them, that anyone can read without Preston, and one more file,
// preston.json, with all that Markdown can't hold: every row the export has, field by
// field. The import makes new rows of those in any notebook of any Preston. What each
// field becomes on the way out and back is in exchanged; a test fails for one that is not
// there. docs/architecture.md, "Export and import", has the reasons.

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/files"
)

const (
	exchangeFormat = "preston"
	// exchangeVersion goes up when an older Preston could not read an export as it is
	// meant. A new field is none: an older one leaves it out, and says so.
	exchangeVersion = 1
	exchangeHead    = "preston.json"
	exchangeDir     = "preston/"
)

// treat is what becomes of a field in an export and in the import of it.
type treat int

const (
	// kept is written as it is, and what it names is renamed on the way back.
	kept treat = iota + 1
	// named is the ID of another row in the export, or nothing if that is not in it.
	named
	// person is who did something. Back in, it is whoever imports.
	person
	// owned says whose alone a row is: only one's own are in an export.
	owned
	// inText is written as a Markdown file.
	inText
	// inDoc is the live document, written beside the Markdown.
	inDoc
	// inFile is where a file's bytes are, which are written as a file.
	inFile
	// measured is read off the bytes as they come back.
	measured
	// let is not in an export: what is deleted, and who holds what for now.
	let
)

// exchanged says what becomes of every field of every entity.
var exchanged = map[string]map[string]treat{
	"subnotebook": {"name": kept, "description": kept, "color": kept, "icon": kept, "sort_by": kept, "language": kept,
		"sort_key": kept, "archived_at": kept, "owner_id": person, "private": kept, "deleted_at": let},
	"note_template": {"name": kept, "color": kept, "fields": kept, "body": kept, "tags": kept, "sort_key": kept, "deleted_at": let},
	"note": {"subnotebook_id": named, "unfiled_by": owned, "parent_id": named, "created_by": person, "changed_by": person, "day": kept,
		"template_id": named, "title": kept, "body": inText, "aliases": kept, "tags": kept, "icon": kept, "picture_id": named, "sort_key": kept,
		"deleted_at": let, "pinned_at": kept, "archived_at": kept, "locked_by": person, "locked_at": kept},
	"note_update":  {"note_id": named, "data": inDoc, "deleted_at": let},
	"note_thread":  {"note_id": named, "created_by": person, "quote": kept, "anchor": kept, "resolved_at": kept, "deleted_at": let},
	"note_comment": {"note_id": named, "thread_id": named, "author_id": person, "body": kept, "edited_at": kept, "deleted_at": let},
	"note_attachment": {"note_id": named, "filename": kept, "mime": kept, "size": measured, "storage_key": inFile, "uploaded_by": person,
		"deleted_at": let},
	"note_field":   {"note_id": named, "field_id": kept, "name": kept, "kind": kept, "value": kept, "sort_key": kept, "deleted_at": let},
	"note_drawing": {"note_id": named, "name": kept, "grid": kept, "snap": kept, "made_by": person, "deleted_at": let},
	"drawing_shape": {"note_id": named, "drawing_id": named, "kind": kept, "box": kept, "points": kept, "text": kept, "style": kept,
		"from_id": named, "to_id": named, "image_id": named, "sort_key": kept, "deleted_at": let},
	"folder": {"subnotebook_id": named, "parent_id": named, "name": kept, "made_by": person, "deleted_at": let},
	"file": {"subnotebook_id": named, "folder_id": named, "name": kept, "uploaded_by": person, "deleted_at": let,
		"checked_out_by": let, "checked_out_at": let},
	"file_version": {"file_id": named, "number": kept, "mime": kept, "size": measured, "storage_key": inFile, "uploaded_by": person,
		"deleted_at": let},
	"note_file":       {"note_id": named, "file_id": named, "added_by": person, "deleted_at": let},
	"dictionary_word": {"user_id": owned, "subnotebook_id": named, "word": kept, "ignored": kept, "deleted_at": let},
	"saved_search":    {"user_id": owned, "name": kept, "query": kept, "filters": kept, "sort_key": kept, "deleted_at": let},
	"favorite":        {"user_id": owned, "note_id": named, "subnotebook_id": named, "sort_key": kept, "deleted_at": let},
	"notebook_theme": {"name": kept, "body": kept, "source_id": kept, "suggested_at": kept, "published_by": person, "published_at": kept,
		"sort_key": kept, "deleted_at": let},
}

// namesA is the entity that a named field names. Those of a favorite are no references of
// the database's, so the field doesn't say.
func namesA(f *field) string {
	if f.ref != "" {
		return f.ref
	}
	return strings.TrimSuffix(f.name, "_id")
}

// What an export is of.
const (
	OfNotebook    = "notebook"
	OfSubnotebook = "subnotebook"
	OfNotes       = "notes"
)

type exchangeName struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// exchangeAbout is what preston.json says before the rows.
type exchangeAbout struct {
	Format   string       `json:"format"`
	Version  int          `json:"version"`
	Made     time.Time    `json:"made"`
	What     string       `json:"what"`
	Name     string       `json:"name"`
	Notebook exchangeName `json:"notebook"`
	By       exchangeName `json:"by"`
	// People are the names of those whose IDs the rows hold.
	People map[string]string `json:"people"`
	// History says that earlier versions are in it.
	History bool `json:"history"`
}

// exchangeRow is a row in preston.json.
type exchangeRow struct {
	ID      string    `json:"id"`
	Made    time.Time `json:"made,omitzero"`
	Changed time.Time `json:"changed,omitzero"`
	// Path is the file with its text or its bytes, and Hash what a text file was when it
	// was written: one that anyone has changed since is read again.
	Path string `json:"path,omitempty"`
	Hash string `json:"hash,omitempty"`
	// Doc is the live document's file, and History that of the earlier versions.
	Doc     string            `json:"doc,omitempty"`
	History string            `json:"history,omitempty"`
	Fields  map[string]any    `json:"fields"`
	Clocks  map[string]string `json:"clocks,omitempty"`
}

// exchangeVersionRow is an earlier version of a note's text, or something that was done to
// the note, in its history file.
type exchangeVersionRow struct {
	At    time.Time `json:"at"`
	Began time.Time `json:"began"`
	By    string    `json:"by,omitempty"`
	Event string    `json:"event,omitempty"`
	Name  string    `json:"name,omitempty"`
	Body  string    `json:"body,omitempty"`
}

func hashOf(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

// drawnID makes an ID of what it stands for that has the shape of one drawn at random:
// those of the other shape are only for what Preston works out from a row itself.
func drawnID(of string) string {
	sum := sha256.Sum256([]byte(of))
	b := sum[:16]
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return uuid.UUID(b).String()
}

// importedID is the ID in a notebook of the nth copy of a row that came from elsewhere. So
// a later import can find what an earlier one made, without the database keeping it.
func importedID(notebookID, from string, n int) string {
	return drawnID("import\n" + notebookID + "\n" + from + "\n" + strconv.Itoa(n))
}

// isPlainID says whether an ID is a UUID written the usual way. All that names one in a
// document can be given another of the same length, and nothing in it moves.
func isPlainID(id string) bool {
	return len(id) == 36 && id[8] == '-' && id[13] == '-' && id[18] == '-' && id[23] == '-' && uuid.Validate(id) == nil
}

// renameIDs gives the UUIDs in some bytes the new ones that ids has for them. The length
// stays, so it does for a Yjs update as well.
func renameIDs(b []byte, ids map[string]string) []byte {
	var out []byte
	for i := 0; i+36 <= len(b); i++ {
		if b[i+8] != '-' || b[i+13] != '-' || b[i+18] != '-' || b[i+23] != '-' {
			continue
		}
		now := ids[string(b[i:i+36])]
		if len(now) != 36 {
			continue
		}
		if out == nil {
			out = bytes.Clone(b)
		}
		copy(out[i:], now)
		i += 35
	}
	if out == nil {
		return b
	}
	return out
}

// renameText is renameIDs for a text, where the new ones may be of another length.
func renameText(s string, ids map[string]string) string {
	var out strings.Builder
	from := 0
	for i := 0; i+36 <= len(s); i++ {
		if s[i+8] != '-' || s[i+13] != '-' || s[i+18] != '-' || s[i+23] != '-' {
			continue
		}
		if now := ids[s[i:i+36]]; now != "" {
			out.WriteString(s[from:i])
			out.WriteString(now)
			from = i + 36
			i += 35
		}
	}
	if from == 0 {
		return s
	}
	return out.String() + s[from:]
}

// keptAddress is the address of a note's own file or of a version of one in Files.
var keptAddress = regexp.MustCompile(`^(https?://[^/]+)?/api/v1/notebooks/[A-Za-z0-9-]{1,64}/(attachments|file-versions)/([A-Za-z0-9-]{1,64})/file(\?[^#]*)?$`)

// keptInText finds them in Markdown.
var keptInText = regexp.MustCompile(`/api/v1/notebooks/[A-Za-z0-9-]{1,64}/(attachments|file-versions)/([A-Za-z0-9-]{1,64})/file`)

const (
	attachmentsPart = "attachments"
	versionsPart    = "file-versions"
)

func keptFile(notebookID, part, id string) string {
	return "/api/v1/notebooks/" + notebookID + "/" + part + "/" + id + "/file"
}

// keptIn is which file of Preston's an address is of.
func keptIn(address string) (part, id string, ok bool) {
	m := keptAddress.FindStringSubmatch(address)
	if m == nil || m[1] != "" && (appHost == "" || !strings.EqualFold(address[strings.Index(address, "://")+3:len(m[1])], appHost)) {
		return "", "", false
	}
	return m[2], m[3], true
}

// fromTo is the address of one file of an export in another, as Markdown has it.
func fromTo(from, to string) string {
	dir := strings.Split(path.Dir(from), "/")
	if dir[0] == "." {
		dir = nil
	}
	parts := strings.Split(to, "/")
	same := 0
	for same < len(dir) && same < len(parts)-1 && dir[same] == parts[same] {
		same++
	}
	var out []string
	for range dir[same:] {
		out = append(out, "..")
	}
	for _, p := range parts[same:] {
		out = append(out, strings.ReplaceAll(url.PathEscape(p), ":", "%3A"))
	}
	return strings.Join(out, "/")
}

// placeOfAddress is the file in an export that a relative address in one of its texts is
// of, and what comes after the # in it.
func placeOfAddress(from, address string) (at, rest string, ok bool) {
	if address == "" || strings.HasPrefix(address, "/") || strings.HasPrefix(address, "#") || strings.Contains(address, "\\") {
		return "", "", false
	}
	if i := strings.IndexByte(address, '#'); i >= 0 {
		address, rest = address[:i], address[i:]
	}
	if i := strings.IndexAny(address, ":?"); i >= 0 {
		return "", "", false
	}
	plain, err := url.PathUnescape(address)
	if err != nil {
		return "", "", false
	}
	at = path.Join(path.Dir(from), plain)
	return at, rest, at != "." && at != ".." && !strings.HasPrefix(at, "../")
}

// longestName is how many characters a file's name in an export takes from what it is
// called, and deepest how long a folder's path may be before those under it go beside it:
// Windows takes 260 characters in all.
const (
	longestName = 60
	deepest     = 110
)

var (
	notInNames   = regexp.MustCompile(`[<>:"/\\|?*\x00-\x1f\x7f]+`)
	manySpaces   = regexp.MustCompile(`\s+`)
	windowsNames = regexp.MustCompile(`(?i)^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$`)
)

// asFileName is a name that a file can have on any computer.
func asFileName(name, otherwise string) string {
	name = notInNames.ReplaceAllString(name, " ")
	name = strings.TrimSpace(manySpaces.ReplaceAllString(name, " "))
	if r := []rune(name); len(r) > longestName {
		name = string(r[:longestName])
	}
	name = strings.TrimLeft(strings.TrimRight(name, " ."), " ")
	if strings.HasPrefix(name, ".") {
		name = "_" + name
	}
	if name == "" {
		return otherwise
	}
	if windowsNames.MatchString(name) {
		name += "_"
	}
	return name
}

// FileName is a name that a folder can have on any computer.
func FileName(name string) string { return asFileName(name, "Preston") }

// asKeptName is asFileName for a file with an ending, which it keeps.
func asKeptName(name string) string {
	name = files.CleanName(name)
	end := path.Ext(name)
	if len(end) > 12 || len(end) < 2 || notInNames.MatchString(end) || strings.ContainsAny(end, " ") {
		end = ""
	}
	return asFileName(strings.TrimSuffix(name, end), "file") + end
}

// exportPaths are the paths of an export's files that are taken. Capitals make no difference on
// most computers.
type exportPaths map[string]bool

// free takes the first path in a folder for a name with any of some endings.
func (p exportPaths) free(dir, name string, ends ...string) string {
	for n := 1; ; n++ {
		at := dir + name
		if n > 1 {
			at = fmt.Sprintf("%s%s (%d)", dir, name, n)
		}
		low := strings.ToLower(at)
		taken := false
		for _, end := range ends {
			taken = taken || p[low+strings.ToLower(end)]
		}
		if taken {
			continue
		}
		for _, end := range ends {
			p[low+strings.ToLower(end)] = true
		}
		return at
	}
}

// renamesIn is whether a kept text may name rows, and by their IDs alone.
var renamesIn = map[string]bool{
	"subnotebook.description": true, "note_template.body": true, "note_comment.body": true, "note_field.value": true,
}

// renameKept is a kept value with the new IDs of what it names: a link in a text, the group
// a shape is in, what a saved search looks through.
func renameKept(e *entity, name string, val any, ids map[string]string) any {
	switch v := val.(type) {
	case string:
		if now, ok := ids[v]; ok && e.name == "note_field" && name == "value" {
			return now
		}
		if renamesIn[e.name+"."+name] {
			return renameText(v, ids)
		}
	case jsonText:
		var part any
		var err error
		if name != "style" && name != "filters" {
			return val
		}
		if part, err = decodeJSON([]byte(v)); err != nil {
			return val
		}
		changed := false
		give := func(m map[string]any, key string) {
			if id, _ := m[key].(string); ids[id] != "" {
				m[key], changed = ids[id], true
			}
		}
		if style, ok := part.(map[string]any); ok {
			give(style, "in")
		}
		if list, ok := part.([]any); ok {
			for _, f := range list {
				if f, ok := f.(map[string]any); ok {
					give(f, "id")
				}
			}
		}
		if !changed {
			return val
		}
		if raw, err := json.Marshal(part); err == nil {
			return jsonText(raw)
		}
	}
	return val
}
