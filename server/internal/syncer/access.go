package syncer

// Who may write a row. What they may do in a subnotebook is authz's
// table; here is what each kind of row needs of it, and the refusals.

import (
	"context"
	"database/sql"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/authz"
)

// NotAllowedCode marks an op refused because its sender may not write there:
// their role in the subnotebook does not allow it, or as far as they are told there
// is no such place. The app sets the words in it aside for them.
const NotAllowedCode = "not_allowed"

// notebookOnly names, for a refusal, the rows a guest can never write.
var notebookOnly = map[string]string{"subnotebook": "subnotebooks", "notebook_theme": "notebook themes",
	"note_template": "templates"}

// guestRule is what a guest may do, for a refusal.
const guestRule = "Guests can only change what is in the subnotebooks shared with them."

func notAllowed(format string, args ...any) error {
	err := refuse(apperr.Forbidden, "", format, args...).(*rejection)
	err.code = NotAllowedCode
	return err
}

// goneRefusal refuses a change to a row that is not there, in the same words
// whether it is gone for good or only not theirs to see.
func goneRefusal() error {
	return notAllowed("What this belongs to is gone, or is no longer shared with you.")
}

// guestRefusal says which rule refused a guest's write where the guest's
// own request decides it: the kind of row. Anything else gets the general
// rule, which says nothing of rows they cannot see.
func guestRefusal(e *entity) error {
	if what, ok := notebookOnly[e.name]; ok {
		return notAllowed("Guests can't make or change %s; they work in the subnotebooks shared with them.", what)
	}
	return notAllowed(guestRule)
}

// roleRefusal says what a role in a subnotebook does not allow.
func roleRefusal(what string) error {
	return notAllowed("Your role in this subnotebook does not allow %s.", what)
}

// changesTo are the accepted fields whose value an op changed.
func changesTo(r *row, previous map[string]any, accepted []string) []string {
	var out []string
	for _, name := range accepted {
		if !r.exists || !sameValue(previous[name], r.values[name]) {
			out = append(out, name)
		}
	}
	return out
}

// needs is how much someone must be allowed to do in a subnotebook to write one of
// an entity's rows there.
func (e *entity) needs() authz.Level {
	if e.level != authz.Nothing {
		return e.level
	}
	return authz.All
}

// mayWrite refuses an op whose sender may not write the row, where it was or
// where the op puts it.
// hidden is the first field of the op that names a row the viewer is not told
// of (namesHidden).
func (v *viewer) mayWrite(e *entity, r *row, previous map[string]any, before, after scope, hidden *field, accepted []string) error {
	if v.all {
		return nil
	}
	if e.adminsOnly && !authz.Can(v.role, authz.ManageMembers) {
		return notAllowed("Only owners and admins can change the notebook's themes.")
	}
	if v.only != nil && e.name == "subnotebook" {
		return notAllowed(reachRule)
	}
	if e.name == "subnotebook" && !r.exists && !v.inNotebook() {
		return guestRefusal(e)
	}
	need := e.needs()
	if err := v.mayWriteIn(e, after, need, hidden); err != nil {
		return err
	}
	if r.exists && before != after {
		if err := v.mayWriteIn(e, before, need, nil); err != nil {
			return err
		}
	}
	if r.exists && e.name == "subnotebook" {
		return v.mayChangeSubnotebook(r, changesTo(r, previous, accepted))
	}
	return nil
}

// mayWriteIn is mayWrite for one scope.
func (v *viewer) mayWriteIn(e *entity, in scope, need authz.Level, hidden *field) error {
	subnotebook, ok := in.subnotebook()
	switch {
	case in == members, in == everyone:
		if !v.inNotebook() {
			return v.kindRefusal(e)
		}
	case !v.sees(in):
		// Naming a row they are not told of is answered as naming one that
		// never was is: for a guest here, for a member by checkRefs.
		switch {
		case hidden != nil && !v.inNotebook():
			return v.kindRefusal(e)
		case hidden != nil:
			return missingRef(e, hidden)
		case v.only != nil:
			return notAllowed(reachRule)
		}
		return goneRefusal()
	case ok && v.level(subnotebook) < need:
		return roleRefusal("this change")
	}
	return nil
}

// missingRef refuses a field that points at a row that is not there, or that
// the one asking is not told of.
func missingRef(e *entity, f *field) error {
	err := refuse(apperr.Invalid, f.name, "%s points at a %s that does not exist.", f.name, f.ref).(*rejection)
	// The app sets what was written aside.
	err.code = NotAllowedCode
	return err
}

// namesHidden is the first of the accepted fields that points at a row the
// viewer cannot see, if one does.
func (s *Service) namesHidden(ctx context.Context, tx *sql.Tx, v *viewer, e *entity, r *row, accepted []string, notebookID string) (*field, error) {
	if v.all {
		return nil, nil
	}
	for _, name := range accepted {
		f := e.field(name)
		id, _ := r.values[name].(string)
		if f.kind != kRef || id == "" {
			continue
		}
		target, err := s.visibleRow(ctx, tx, v, entities[f.ref], id, notebookID)
		if err != nil || target == nil {
			return f, err
		}
	}
	return nil, nil
}

// mayChangeSubnotebook holds a change to a subnotebook's own row to what its fields
// mean: putting it away or deleting it is more than editing it.
func (v *viewer) mayChangeSubnotebook(r *row, names []string) error {
	role := v.in(r.id)
	for _, name := range names {
		switch name {
		case "archived_at":
			if !authz.CanInSubnotebook(role, authz.ArchiveSubnotebook) {
				return roleRefusal("archiving it")
			}
		case "deleted_at":
			if !authz.CanInSubnotebook(role, authz.DeleteSubnotebook) {
				return notAllowed("Only the subnotebook's owner, or the notebook's owners and admins, can delete it or bring it back.")
			}
		}
	}
	return nil
}

// mayRelease is whether the viewer may end someone else's check-out of a file.
func (v *viewer) mayRelease(file *row) bool {
	if subnotebook, _ := file.values["subnotebook_id"].(string); subnotebook != "" {
		return authz.CanInSubnotebook(v.in(subnotebook), authz.ReleaseFile)
	}
	return authz.Can(v.role, authz.ReleaseCheckout)
}

// mayDeleteOthers is whether the viewer may delete what others wrote about
// what is in a scope. In their own Unfiled they have all that an owner has.
func (v *viewer) mayDeleteOthers(in scope) bool {
	if subnotebook, ok := in.subnotebook(); ok {
		return authz.CanInSubnotebook(v.in(subnotebook), authz.DeleteComments)
	}
	return in != members && in != everyone && v.sees(in) || authz.Can(v.role, authz.ManageMembers)
}

// mayReadHistory refuses someone who sees a text the history of it.
func (v *viewer) mayReadHistory(in scope) error {
	if subnotebook, ok := in.subnotebook(); ok && !authz.CanInSubnotebook(v.in(subnotebook), authz.ReadHistory) {
		return apperr.New(apperr.Forbidden, "Your role in this subnotebook does not allow reading its history.")
	}
	return nil
}

// ownNew gives a new subnotebook its owner, whoever makes it.
func (v *viewer) ownNew(r *row, op Op, accepted, news *[]string) {
	if r.exists {
		return
	}
	v.subnotebooks.Own(r.id)
	r.values["owner_id"], r.clocks["owner_id"] = v.userID, op.HLC
	*accepted, *news = append(*accepted, "owner_id"), append(*news, "owner_id")
}

// knownSubnotebooks are the subnotebooks of a notebook whose privacy the viewer's
// access was read with.
func (s *Service) knownSubnotebooks(ctx context.Context, v *viewer, notebookID string) (map[string]bool, error) {
	subnotebooks, err := s.st.ListSubnotebooks(ctx, notebookID)
	if err != nil {
		return nil, err
	}
	known := make(map[string]bool, len(subnotebooks))
	for _, p := range subnotebooks {
		if v.all || v.subnotebooks.Knows(p.ID) || !p.Private && v.in(p.ID).Valid() {
			known[p.ID] = true
		}
	}
	return known, nil
}
