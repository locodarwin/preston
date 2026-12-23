package authz

// Roles in a subnotebook. A notebook's role says what someone may do with the
// notebook; what they may do in one of its subnotebooks is decided here, from who
// owns the subnotebook, the role they were given in it, and their role in the
// notebook. All of it is data: subnotebookTable says what a role does with what is
// in a subnotebook, and subnotebookActions who may do the few things that are more
// than changing what is in it.

// SubnotebookRole is what someone is in a subnotebook. Empty is nobody there.
type SubnotebookRole string

const (
	SubnotebookOwner SubnotebookRole = "owner"
	Editor           SubnotebookRole = "editor"
	Commenter        SubnotebookRole = "commenter"
	Reader           SubnotebookRole = "reader"
	NotInSubnotebook SubnotebookRole = ""
)

// SubnotebookRoles lists every role in a subnotebook, highest first.
var SubnotebookRoles = []SubnotebookRole{SubnotebookOwner, Editor, Commenter, Reader}

// Level is how much someone may do with what is in a subnotebook: its notes with
// everything on them, its files, its words, and its own name and look. Each
// includes the ones before it.
type Level int

const (
	// Nothing: it is not sent to them, and does not exist as far as they
	// are told.
	Nothing Level = iota
	// See is reading it, comments and files with it.
	See
	// Comment is writing one's own comments too.
	Comment
	// All is changing anything in it.
	All
)

// subnotebookTable is what each role may do. A role left out is Nothing.
var subnotebookTable = map[SubnotebookRole]Level{
	SubnotebookOwner: All,
	Editor:           All,
	Commenter:        Comment,
	Reader:           See,
}

// SubnotebookAction is something done in a subnotebook that is not simply changing
// what is in it.
type SubnotebookAction string

const (
	// ReadHistory is seeing what its notes said before.
	ReadHistory SubnotebookAction = "subnotebook.history"
	// ArchiveSubnotebook is putting it away, or taking it out again.
	ArchiveSubnotebook SubnotebookAction = "subnotebook.archive"
	// DeleteSubnotebook is putting it in the trash, or taking it out.
	DeleteSubnotebook SubnotebookAction = "subnotebook.delete"
	// ManagePeople is inviting people to it, changing their roles, taking
	// them out, and handing it to someone else.
	ManagePeople SubnotebookAction = "subnotebook.people"
	// MoveSubnotebook is taking it to another notebook.
	MoveSubnotebook SubnotebookAction = "subnotebook.move"
	// DeleteComments is deleting someone else's comments.
	DeleteComments SubnotebookAction = "subnotebook.comments.delete"
	// ReleaseFile is ending someone else's check-out of one of its files.
	ReleaseFile SubnotebookAction = "subnotebook.files.release"
)

// subnotebookActions is the lowest role allowed each action.
var subnotebookActions = map[SubnotebookAction]SubnotebookRole{
	ReadHistory:        Editor,
	ArchiveSubnotebook: Editor,
	DeleteSubnotebook:  SubnotebookOwner,
	ManagePeople:       SubnotebookOwner,
	MoveSubnotebook:    SubnotebookOwner,
	DeleteComments:     SubnotebookOwner,
	ReleaseFile:        SubnotebookOwner,
}

// meets is the lowest role someone in a subnotebook may learn is in it with them.
// Everyone sees the comments, so everyone knows of those who write them;
// readers are known to those who can change things only.
var meets = map[SubnotebookRole]SubnotebookRole{
	SubnotebookOwner: Reader,
	Editor:           Reader,
	Commenter:        Commenter,
	Reader:           Commenter,
}

// Valid reports whether r is a role in a subnotebook.
func (r SubnotebookRole) Valid() bool { return r.rank() > 0 }

func (r SubnotebookRole) rank() int {
	for i, known := range SubnotebookRoles {
		if r == known {
			return len(SubnotebookRoles) - i
		}
	}
	return 0
}

// AtLeast reports whether r may do whatever other may.
func (r SubnotebookRole) AtLeast(other SubnotebookRole) bool {
	return r.Valid() && other.Valid() && r.rank() >= other.rank()
}

// Level is what someone with a role in a subnotebook may do with what is in it.
func (r SubnotebookRole) Level() Level { return subnotebookTable[r] }

// CanInSubnotebook reports whether a role in a subnotebook may perform an action
// there. Unknown roles and actions are always refused.
func CanInSubnotebook(r SubnotebookRole, action SubnotebookAction) bool {
	min, ok := subnotebookActions[action]
	return ok && r.AtLeast(min)
}

// Meets reports whether someone in a subnotebook may learn that another is in it.
func (r SubnotebookRole) Meets(other SubnotebookRole) bool {
	min, ok := meets[r]
	return ok && other.AtLeast(min)
}

// InSubnotebook is someone's role in a subnotebook: its owner's own; in a private one
// what they were given there, whatever they are in the notebook; and in any
// other the higher of that and what the notebook makes them. The notebook's
// owners and admins can do there what the subnotebook's owner can, and its members
// are editors. notebook is empty for someone who is not in the notebook, who is
// in no subnotebook of it.
func InSubnotebook(notebook Role, owns, private bool, given SubnotebookRole) SubnotebookRole {
	if !notebook.Valid() {
		return NotInSubnotebook
	}
	if owns {
		return SubnotebookOwner
	}
	if !given.Valid() {
		given = NotInSubnotebook
	}
	if private {
		return given
	}
	through := NotInSubnotebook
	switch {
	case Can(notebook, ManageMembers):
		through = SubnotebookOwner
	case Can(notebook, EditContent):
		through = Editor
	}
	if through.rank() > given.rank() {
		return through
	}
	return given
}
