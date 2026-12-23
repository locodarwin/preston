package authz

// Roles in a project. A library's role says what someone may do with the
// library; what they may do in one of its projects is decided here, from who
// owns the project, the role they were given in it, and their role in the
// library. All of it is data: projectTable says what a role does with what is
// in a project, and projectActions who may do the few things that are more
// than changing what is in it.

// ProjectRole is what someone is in a project. Empty is nobody there.
type ProjectRole string

const (
	ProjectOwner ProjectRole = "owner"
	Editor       ProjectRole = "editor"
	Commenter    ProjectRole = "commenter"
	Reader       ProjectRole = "reader"
	NotInProject ProjectRole = ""
)

// ProjectRoles lists every role in a project, highest first.
var ProjectRoles = []ProjectRole{ProjectOwner, Editor, Commenter, Reader}

// Level is how much someone may do with what is in a project: its pages with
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

// projectTable is what each role may do. A role left out is Nothing.
var projectTable = map[ProjectRole]Level{
	ProjectOwner: All,
	Editor:       All,
	Commenter:    Comment,
	Reader:       See,
}

// ProjectAction is something done in a project that is not simply changing
// what is in it.
type ProjectAction string

const (
	// ReadHistory is seeing what its pages said before.
	ReadHistory ProjectAction = "project.history"
	// ArchiveProject is putting it away, or taking it out again.
	ArchiveProject ProjectAction = "project.archive"
	// DeleteProject is putting it in the trash, or taking it out.
	DeleteProject ProjectAction = "project.delete"
	// ManagePeople is inviting people to it, changing their roles, taking
	// them out, and handing it to someone else.
	ManagePeople ProjectAction = "project.people"
	// MoveProject is taking it to another library.
	MoveProject ProjectAction = "project.move"
	// DeleteComments is deleting someone else's comments.
	DeleteComments ProjectAction = "project.comments.delete"
	// ReleaseFile is ending someone else's check-out of one of its files.
	ReleaseFile ProjectAction = "project.files.release"
)

// projectActions is the lowest role allowed each action.
var projectActions = map[ProjectAction]ProjectRole{
	ReadHistory:    Editor,
	ArchiveProject: Editor,
	DeleteProject:  ProjectOwner,
	ManagePeople:   ProjectOwner,
	MoveProject:    ProjectOwner,
	DeleteComments: ProjectOwner,
	ReleaseFile:    ProjectOwner,
}

// meets is the lowest role someone in a project may learn is in it with them.
// Everyone sees the comments, so everyone knows of those who write them;
// readers are known to those who can change things only.
var meets = map[ProjectRole]ProjectRole{
	ProjectOwner: Reader,
	Editor:       Reader,
	Commenter:    Commenter,
	Reader:       Commenter,
}

// Valid reports whether r is a role in a project.
func (r ProjectRole) Valid() bool { return r.rank() > 0 }

func (r ProjectRole) rank() int {
	for i, known := range ProjectRoles {
		if r == known {
			return len(ProjectRoles) - i
		}
	}
	return 0
}

// AtLeast reports whether r may do whatever other may.
func (r ProjectRole) AtLeast(other ProjectRole) bool {
	return r.Valid() && other.Valid() && r.rank() >= other.rank()
}

// Level is what someone with a role in a project may do with what is in it.
func (r ProjectRole) Level() Level { return projectTable[r] }

// CanInProject reports whether a role in a project may perform an action
// there. Unknown roles and actions are always refused.
func CanInProject(r ProjectRole, action ProjectAction) bool {
	min, ok := projectActions[action]
	return ok && r.AtLeast(min)
}

// Meets reports whether someone in a project may learn that another is in it.
func (r ProjectRole) Meets(other ProjectRole) bool {
	min, ok := meets[r]
	return ok && other.AtLeast(min)
}

// InProject is someone's role in a project: its owner's own; in a private one
// what they were given there, whatever they are in the library; and in any
// other the higher of that and what the library makes them. The library's
// owners and admins can do there what the project's owner can, and its members
// are editors. library is empty for someone who is not in the library, who is
// in no project of it.
func InProject(library Role, owns, private bool, given ProjectRole) ProjectRole {
	if !library.Valid() {
		return NotInProject
	}
	if owns {
		return ProjectOwner
	}
	if !given.Valid() {
		given = NotInProject
	}
	if private {
		return given
	}
	through := NotInProject
	switch {
	case Can(library, ManageMembers):
		through = ProjectOwner
	case Can(library, EditContent):
		through = Editor
	}
	if through.rank() > given.rank() {
		return through
	}
	return given
}
