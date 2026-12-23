package authz

import "testing"

// The whole of who may do what in a subnotebook, as the owner decided it: a change
// to a table in subnotebook.go changes a line here too.
func TestSubnotebookTable(t *testing.T) {
	want := map[SubnotebookRole]Level{SubnotebookOwner: All, Editor: All, Commenter: Comment, Reader: See, NotInSubnotebook: Nothing, "Editor": Nothing, "boss": Nothing}
	for role, level := range want {
		if got := role.Level(); got != level {
			t.Errorf("a %q may do %d in a subnotebook, want %d", role, got, level)
		}
	}
	if len(want) != len(subnotebookTable)+3 {
		t.Errorf("%d roles are checked, and there are %d", len(want)-3, len(subnotebookTable))
	}

	actions := map[SubnotebookAction][]SubnotebookRole{
		ReadHistory: {SubnotebookOwner, Editor}, ArchiveSubnotebook: {SubnotebookOwner, Editor}, DeleteSubnotebook: {SubnotebookOwner},
		ManagePeople: {SubnotebookOwner}, MoveSubnotebook: {SubnotebookOwner}, DeleteComments: {SubnotebookOwner}, ReleaseFile: {SubnotebookOwner},
		"subnotebook.burn": {},
	}
	for action, allowed := range actions {
		for _, role := range append([]SubnotebookRole{NotInSubnotebook, "boss"}, SubnotebookRoles...) {
			may := false
			for _, r := range allowed {
				may = may || r == role
			}
			if got := CanInSubnotebook(role, action); got != may {
				t.Errorf("a %q may %s: %v, want %v", role, action, got, may)
			}
		}
	}
	if len(actions) != len(subnotebookActions)+1 {
		t.Errorf("%d actions are checked, and there are %d", len(actions)-1, len(subnotebookActions))
	}
}

func TestInSubnotebook(t *testing.T) {
	for _, c := range []struct {
		notebook      Role
		owns, private bool
		given, want   SubnotebookRole
	}{
		// Open to the notebook.
		{Owner, false, false, NotInSubnotebook, SubnotebookOwner}, {Admin, false, false, NotInSubnotebook, SubnotebookOwner}, {Member, false, false, NotInSubnotebook, Editor},
		{Guest, false, false, NotInSubnotebook, NotInSubnotebook}, {Guest, false, false, Editor, Editor}, {Member, true, false, NotInSubnotebook, SubnotebookOwner},
		// The higher of the two counts.
		{Member, false, false, Reader, Editor}, {Admin, false, false, Commenter, SubnotebookOwner},
		// Private: only what is given, to admins and owners too.
		{Owner, false, true, NotInSubnotebook, NotInSubnotebook}, {Admin, false, true, NotInSubnotebook, NotInSubnotebook}, {Member, false, true, NotInSubnotebook, NotInSubnotebook},
		{Owner, false, true, Reader, Reader}, {Member, false, true, Editor, Editor}, {Guest, false, true, Commenter, Commenter},
		{Member, true, true, NotInSubnotebook, SubnotebookOwner}, {Guest, true, true, NotInSubnotebook, SubnotebookOwner},
		// Nobody in the notebook is in none of its subnotebooks, whatever is left over.
		{"", true, false, Editor, NotInSubnotebook}, {"", false, true, Editor, NotInSubnotebook}, {"boss", false, false, NotInSubnotebook, NotInSubnotebook},
		{Guest, false, false, "boss", NotInSubnotebook},
	} {
		if got := InSubnotebook(c.notebook, c.owns, c.private, c.given); got != c.want {
			t.Errorf("InSubnotebook(%q, owns %v, private %v, given %q) = %q, want %q", c.notebook, c.owns, c.private, c.given, got, c.want)
		}
	}
}

// Whom each role may know of in a subnotebook.
func TestMeets(t *testing.T) {
	for role, sees := range map[SubnotebookRole]int{SubnotebookOwner: 4, Editor: 4, Commenter: 3, Reader: 3, NotInSubnotebook: 0} {
		for i, other := range SubnotebookRoles {
			if got := role.Meets(other); got != (i < sees) {
				t.Errorf("a %q knows of a %s: %v", role, other, got)
			}
		}
		if role.Meets(NotInSubnotebook) {
			t.Errorf("a %q knows of someone who is not there", role)
		}
	}
}
