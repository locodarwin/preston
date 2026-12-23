package authz

import (
	"strings"
	"testing"
)

// The whole of who may do what in a book, as the owner decided it: a change
// to a table in book.go changes a line here too.
func TestBookTable(t *testing.T) {
	letters := map[Level]string{Nothing: "-", See: "see", Comment: "comment", Words: "words", All: "all"}
	want := map[BookRole]string{
		//          text   talk     desk   bible    notes  series
		BookOwner: "all    all      all    all      all    all",
		CoAuthor:  "all    all      all    all      all    all",
		Editor:    "words  comment  words  comment  -      see",
		Commenter: "see    comment  -      -        -      -",
		Reader:    "see    -        -      -        -      -",
		NotInBook: "-      -        -      -        -      -",
		"boss":    "-      -        -      -        -      -",
	}
	for role, line := range want {
		for i, level := range strings.Fields(line) {
			if got := InPart(Member, role, Parts[i]); letters[got] != level {
				t.Errorf("a %q has %s of a book's %s, want %s", role, letters[got], Parts[i], level)
			}
			// A guest is told nothing of the series, whatever they may do.
			if got := InPart(Guest, role, Parts[i]); Parts[i] == Series && got != Nothing || Parts[i] != Series && letters[got] != level {
				t.Errorf("a guest who is a %q has %s of a book's %s", role, letters[got], Parts[i])
			}
		}
	}

	actions := map[BookAction][]BookRole{
		ReadSynopses: {BookOwner, CoAuthor, Editor}, ArchiveBook: {BookOwner, CoAuthor}, DeleteBook: {BookOwner},
		ManagePeople: {BookOwner}, DeleteComments: {BookOwner}, ReleaseFile: {BookOwner}, DeleteDraft: {BookOwner},
		"book.burn": {},
	}
	for action, allowed := range actions {
		for _, role := range append([]BookRole{NotInBook, "boss"}, BookRoles...) {
			may := false
			for _, r := range allowed {
				may = may || r == role
			}
			if got := CanInBook(role, action); got != may {
				t.Errorf("a %q may %s: %v, want %v", role, action, got, may)
			}
		}
	}
	if len(actions) != len(bookActions)+1 {
		t.Errorf("%d actions are checked, and there are %d", len(actions)-1, len(bookActions))
	}
}

func TestInBook(t *testing.T) {
	for _, c := range []struct {
		library       Role
		owns, private bool
		given, want   BookRole
	}{
		// Open to the library.
		{Owner, false, false, NotInBook, BookOwner}, {Admin, false, false, NotInBook, BookOwner}, {Member, false, false, NotInBook, CoAuthor},
		{Guest, false, false, NotInBook, NotInBook}, {Guest, false, false, Editor, Editor}, {Member, true, false, NotInBook, BookOwner},
		// The higher of the two counts.
		{Member, false, false, Reader, CoAuthor}, {Admin, false, false, Commenter, BookOwner},
		// Private: only what is given, to admins and owners too.
		{Owner, false, true, NotInBook, NotInBook}, {Admin, false, true, NotInBook, NotInBook}, {Member, false, true, NotInBook, NotInBook},
		{Owner, false, true, Reader, Reader}, {Member, false, true, CoAuthor, CoAuthor}, {Guest, false, true, Commenter, Commenter},
		{Member, true, true, NotInBook, BookOwner}, {Guest, true, true, NotInBook, BookOwner},
		// Nobody in the library is in none of its books, whatever is left over.
		{"", true, false, CoAuthor, NotInBook}, {"", false, true, CoAuthor, NotInBook}, {"boss", false, false, NotInBook, NotInBook},
		{Guest, false, false, "boss", NotInBook},
	} {
		if got := InBook(c.library, c.owns, c.private, c.given); got != c.want {
			t.Errorf("InBook(%q, owns %v, private %v, given %q) = %q, want %q", c.library, c.owns, c.private, c.given, got, c.want)
		}
	}
}

// Whom each role may know of in a book.
func TestMeets(t *testing.T) {
	for role, sees := range map[BookRole]int{BookOwner: 5, CoAuthor: 5, Editor: 4, Commenter: 4, Reader: 2, NotInBook: 0} {
		for i, other := range BookRoles {
			if got := role.Meets(other); got != (i < sees) {
				t.Errorf("a %q knows of a %s: %v", role, other, got)
			}
		}
		if role.Meets(NotInBook) {
			t.Errorf("a %q knows of someone who is not there", role)
		}
	}
}
