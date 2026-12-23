package authz

import "testing"

// The whole of who may do what in a project, as the owner decided it: a change
// to a table in project.go changes a line here too.
func TestProjectTable(t *testing.T) {
	want := map[ProjectRole]Level{ProjectOwner: All, Editor: All, Commenter: Comment, Reader: See, NotInProject: Nothing, "co_author": Nothing, "boss": Nothing}
	for role, level := range want {
		if got := role.Level(); got != level {
			t.Errorf("a %q may do %d in a project, want %d", role, got, level)
		}
	}
	if len(want) != len(projectTable)+3 {
		t.Errorf("%d roles are checked, and there are %d", len(want)-3, len(projectTable))
	}

	actions := map[ProjectAction][]ProjectRole{
		ReadHistory: {ProjectOwner, Editor}, ArchiveProject: {ProjectOwner, Editor}, DeleteProject: {ProjectOwner},
		ManagePeople: {ProjectOwner}, MoveProject: {ProjectOwner}, DeleteComments: {ProjectOwner}, ReleaseFile: {ProjectOwner},
		"project.burn": {},
	}
	for action, allowed := range actions {
		for _, role := range append([]ProjectRole{NotInProject, "boss"}, ProjectRoles...) {
			may := false
			for _, r := range allowed {
				may = may || r == role
			}
			if got := CanInProject(role, action); got != may {
				t.Errorf("a %q may %s: %v, want %v", role, action, got, may)
			}
		}
	}
	if len(actions) != len(projectActions)+1 {
		t.Errorf("%d actions are checked, and there are %d", len(actions)-1, len(projectActions))
	}
}

func TestInProject(t *testing.T) {
	for _, c := range []struct {
		library       Role
		owns, private bool
		given, want   ProjectRole
	}{
		// Open to the library.
		{Owner, false, false, NotInProject, ProjectOwner}, {Admin, false, false, NotInProject, ProjectOwner}, {Member, false, false, NotInProject, Editor},
		{Guest, false, false, NotInProject, NotInProject}, {Guest, false, false, Editor, Editor}, {Member, true, false, NotInProject, ProjectOwner},
		// The higher of the two counts.
		{Member, false, false, Reader, Editor}, {Admin, false, false, Commenter, ProjectOwner},
		// Private: only what is given, to admins and owners too.
		{Owner, false, true, NotInProject, NotInProject}, {Admin, false, true, NotInProject, NotInProject}, {Member, false, true, NotInProject, NotInProject},
		{Owner, false, true, Reader, Reader}, {Member, false, true, Editor, Editor}, {Guest, false, true, Commenter, Commenter},
		{Member, true, true, NotInProject, ProjectOwner}, {Guest, true, true, NotInProject, ProjectOwner},
		// Nobody in the library is in none of its projects, whatever is left over.
		{"", true, false, Editor, NotInProject}, {"", false, true, Editor, NotInProject}, {"boss", false, false, NotInProject, NotInProject},
		{Guest, false, false, "boss", NotInProject},
	} {
		if got := InProject(c.library, c.owns, c.private, c.given); got != c.want {
			t.Errorf("InProject(%q, owns %v, private %v, given %q) = %q, want %q", c.library, c.owns, c.private, c.given, got, c.want)
		}
	}
}

// Whom each role may know of in a project.
func TestMeets(t *testing.T) {
	for role, sees := range map[ProjectRole]int{ProjectOwner: 4, Editor: 4, Commenter: 3, Reader: 3, NotInProject: 0} {
		for i, other := range ProjectRoles {
			if got := role.Meets(other); got != (i < sees) {
				t.Errorf("a %q knows of a %s: %v", role, other, got)
			}
		}
		if role.Meets(NotInProject) {
			t.Errorf("a %q knows of someone who is not there", role)
		}
	}
}
