package authz

// Roles in a book (a project). A library's role says what someone may do
// with the library; what they may do in one of its books is decided here,
// from who owns the book, the role they were given in it, and their role in
// the library. All of it is data: bookTable says what a role does with each
// part of a book, and bookActions who may do the few things that are not
// about one part.

// BookRole is what someone is in a book. Empty is nobody there.
type BookRole string

const (
	BookOwner BookRole = "owner"
	CoAuthor  BookRole = "co_author"
	Editor    BookRole = "editor"
	Commenter BookRole = "commenter"
	Reader    BookRole = "reader"
	NotInBook BookRole = ""
)

// BookRoles lists every role in a book, highest first.
var BookRoles = []BookRole{BookOwner, CoAuthor, Editor, Commenter, Reader}

// Part is a part of a book, which every row in it belongs to.
type Part string

const (
	// Text is the project itself, its sections and their live documents, and
	// the pictures shown in them.
	Text Part = "text"
	// Talk is the comments on its sections, and who is in them now.
	Talk Part = "talk"
	// Desk is what the writing went through: history, drafts, cuttings.
	Desk Part = "desk"
	// Bible is the story bible with what hangs off its pages, and the book's
	// own words for the spell checker.
	Bible Part = "bible"
	// Notes is the book's notes, and its files.
	Notes Part = "notes"
	// Series is that the book is in a series, and which bibles of the
	// library's it uses. Whatever the role, it is for the library's members
	// only (InPart).
	Series Part = "series"
)

// Parts lists every part of a book.
var Parts = []Part{Text, Talk, Desk, Bible, Notes, Series}

// Level is how much someone may do with a part of a book. Each includes the
// ones before it.
type Level int

const (
	// Nothing: it is not sent to them, and does not exist as far as they
	// are told.
	Nothing Level = iota
	// See is reading it.
	See
	// Comment is writing one's own comments on it.
	Comment
	// Words is changing the words in it, but not what there is.
	Words
	// All is changing anything in it.
	All
)

// bookTable is what each role may do with each part. A part left out is
// Nothing.
var bookTable = map[BookRole]map[Part]Level{
	BookOwner: {Text: All, Talk: All, Desk: All, Bible: All, Notes: All, Series: All},
	CoAuthor:  {Text: All, Talk: All, Desk: All, Bible: All, Notes: All, Series: All},
	Editor:    {Text: Words, Talk: Comment, Desk: Words, Bible: Comment, Series: See},
	Commenter: {Text: See, Talk: Comment},
	Reader:    {Text: See},
}

// BookAction is something done in a book that is not about one part of it.
type BookAction string

const (
	// ReadSynopses is seeing the synopses of its sections.
	ReadSynopses BookAction = "book.synopses"
	// ArchiveBook is putting it away, or taking it out again.
	ArchiveBook BookAction = "book.archive"
	// DeleteBook is putting it in the trash, or taking it out.
	DeleteBook BookAction = "book.delete"
	// ManagePeople is inviting people to it, changing their roles, taking
	// them out, and handing it to someone else.
	ManagePeople BookAction = "book.people"
	// DeleteComments is deleting someone else's comments.
	DeleteComments BookAction = "book.comments.delete"
	// ReleaseFile is ending someone else's check-out of one of its files.
	ReleaseFile BookAction = "book.files.release"
	// DeleteDraft is putting a named draft in the trash, or taking it out.
	DeleteDraft BookAction = "book.drafts.delete"
)

// bookActions is the lowest role allowed each action.
var bookActions = map[BookAction]BookRole{
	ReadSynopses:   Editor,
	ArchiveBook:    CoAuthor,
	DeleteBook:     BookOwner,
	ManagePeople:   BookOwner,
	DeleteComments: BookOwner,
	ReleaseFile:    BookOwner,
	DeleteDraft:    BookOwner,
}

// meets is the lowest role someone in a book may learn is in it with them.
var meets = map[BookRole]BookRole{
	BookOwner: Reader,
	CoAuthor:  Reader,
	Editor:    Commenter,
	Commenter: Commenter,
	Reader:    CoAuthor,
}

// Valid reports whether r is a role in a book.
func (r BookRole) Valid() bool { return r.rank() > 0 }

func (r BookRole) rank() int {
	for i, known := range BookRoles {
		if r == known {
			return len(BookRoles) - i
		}
	}
	return 0
}

// AtLeast reports whether r may do whatever other may.
func (r BookRole) AtLeast(other BookRole) bool {
	return r.Valid() && other.Valid() && r.rank() >= other.rank()
}

// InPart is what someone with a role in a library and one in a book of it may
// do with a part of the book.
func InPart(library Role, r BookRole, p Part) Level {
	if p == Series && !Can(library, EditContent) {
		return Nothing
	}
	return bookTable[r][p]
}

// CanInBook reports whether a role in a book may perform an action there.
// Unknown roles and actions are always refused.
func CanInBook(r BookRole, action BookAction) bool {
	min, ok := bookActions[action]
	return ok && r.AtLeast(min)
}

// Meets reports whether someone in a book may learn that another is in it.
func (r BookRole) Meets(other BookRole) bool {
	min, ok := meets[r]
	return ok && other.AtLeast(min)
}

// InBook is someone's role in a book: its owner's own; in a private one what
// they were given there, whatever they are in the library; and in any other
// the higher of that and what the library makes them. The library's owners
// and admins can do there what the book's owner can, and its members are
// co-authors. library is empty for someone who is not in the library, who is
// in no book of it.
func InBook(library Role, owns, private bool, given BookRole) BookRole {
	if !library.Valid() {
		return NotInBook
	}
	if owns {
		return BookOwner
	}
	if !given.Valid() {
		given = NotInBook
	}
	if private {
		return given
	}
	through := NotInBook
	switch {
	case Can(library, ManageMembers):
		through = BookOwner
	case Can(library, EditContent):
		through = CoAuthor
	}
	if through.rank() > given.rank() {
		return through
	}
	return given
}
