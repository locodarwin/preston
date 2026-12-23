package syncer

// Who may write a row. What they may do with each part of a project is
// authz's table; here is what each kind of row needs of it, and the refusals.

import (
	"context"
	"database/sql"
	"fmt"
	"slices"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/store"
)

// NotAllowedCode marks an op refused because its sender may not write there:
// their role in the book does not allow it, or as far as they are told there
// is no such place. The app sets the words in it aside for them.
const NotAllowedCode = "not_allowed"

// libraryOnly names, for a refusal, the rows a guest can never write.
var libraryOnly = map[string]string{"project": "projects", "series": "series", "library_theme": "library themes",
	"page_template": "page templates", "space_link": "which books use a compendium"}

// guestRule is what a guest may do, for a refusal.
const guestRule = "Guests can only change what is in the projects shared with them."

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
	if what, ok := libraryOnly[e.name]; ok {
		return notAllowed("Guests can't make or change %s; they work on the projects shared with them.", what)
	}
	return notAllowed(guestRule)
}

// roleRefusal says what a role in a book does not allow.
func roleRefusal(what string) error {
	return notAllowed("Your role in this book does not allow %s.", what)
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

// needs is how much someone must be allowed to do with the part a row is in
// for a change to these of its fields.
func (e *entity) needs(created bool, names []string) authz.Level {
	if e.bodyOnly != authz.Nothing && !created && !slices.ContainsFunc(names, func(name string) bool { return name != "body" }) {
		return e.bodyOnly
	}
	if e.level != authz.Nothing {
		return e.level
	}
	return authz.All
}

// mayWrite refuses an op whose sender may not write the row, where it was or
// where the op puts it.
// hidden is the first field of the op that names a row the viewer is not told
// of (namesHidden).
func (v *viewer) mayWrite(e *entity, r *row, previous map[string]any, before, after scope, hidden *field, op Op, accepted, news []string) error {
	if v.all {
		return nil
	}
	if e.adminsOnly && !authz.Can(v.role, authz.ManageMembers) {
		return notAllowed("Only owners and admins can change the library's themes.")
	}
	if e.name == "project" && !r.exists && !v.inLibrary() {
		return guestRefusal(e)
	}
	need := e.needs(!r.exists, accepted)
	if err := v.mayWriteIn(e, after, need, hidden); err != nil {
		return err
	}
	if r.exists && before != after {
		if err := v.mayWriteIn(e, before, need, nil); err != nil {
			return err
		}
	}
	if !r.exists {
		return nil
	}
	switch e.name {
	case "project":
		return v.mayChangeProject(r, changesTo(r, previous, accepted))
	case "space":
		if v.guest() && !guestMayMakeSpace(r, op, news) {
			return guestRefusal(e)
		}
	case "draft":
		project, _, _ := after.book()
		if slices.Contains(changesTo(r, previous, accepted), "deleted_at") && !authz.CanInBook(v.in(project), authz.DeleteDraft) {
			return notAllowed("Only the book's owner, or the library's owners and admins, can delete a draft or bring it back.")
		}
	}
	return nil
}

// mayWriteIn is mayWrite for one scope.
func (v *viewer) mayWriteIn(e *entity, in scope, need authz.Level, hidden *field) error {
	project, part, ok := in.book()
	switch {
	case !ok && in == members, in == everyone:
		if !v.inLibrary() {
			return guestRefusal(e)
		}
	case !ok:
		if !v.sees(in) {
			return notAllowed(guestRule)
		}
	case v.level(project, part) == authz.Nothing:
		// Naming a row they are not told of is answered as naming one that
		// never was is: for a guest here, for a member by checkRefs.
		switch {
		case hidden != nil && !v.inLibrary():
			return guestRefusal(e)
		case hidden != nil:
			return missingRef(e, hidden)
		case v.in(project).Valid():
			return roleRefusal("this")
		}
		return goneRefusal()
	case v.level(project, part) < need:
		return roleRefusal("this change")
	}
	return nil
}

// missingRef refuses a field that points at a row that is not there, or that
// the one asking is not told of.
func missingRef(e *entity, f *field) error {
	err := refuse(apperr.Invalid, f.name, "%s points at a %s that does not exist.", f.name, f.ref).(*rejection)
	// The app offers what was written to copy, or sets it aside.
	err.code = NotAllowedCode
	if _, typing := kindOfRows(e.name); typing {
		err.code = RefusedCode
	}
	return err
}

// namesHidden is the first of the accepted fields that points at a row the
// viewer cannot see, if one does.
func (s *Service) namesHidden(ctx context.Context, tx *sql.Tx, v *viewer, e *entity, r *row, accepted []string, libraryID string) (*field, error) {
	if v.all {
		return nil, nil
	}
	for _, name := range accepted {
		f := e.field(name)
		id, _ := r.values[name].(string)
		if f.kind != kRef || id == "" {
			continue
		}
		target, err := s.visibleRow(ctx, tx, v, entities[f.ref], id, libraryID)
		if err != nil || target == nil {
			return f, err
		}
	}
	return nil, nil
}

// mayChangeProject holds a change to a project's own row to what its fields
// mean: putting it away or deleting it is more than editing the book, and its
// place among the library's other projects is for the library's members.
func (v *viewer) mayChangeProject(r *row, names []string) error {
	role := v.in(r.id)
	for _, name := range names {
		switch name {
		case "series_id", "series_number", "sort_key":
			if v.level(r.id, authz.Series) < authz.All {
				return notAllowed("Only the library's members can change where a book is among the others.")
			}
		case "archived_at":
			if !authz.CanInBook(role, authz.ArchiveBook) {
				return roleRefusal("archiving it")
			}
		case "deleted_at":
			if !authz.CanInBook(role, authz.DeleteBook) {
				return notAllowed("Only the book's owner, or the library's owners and admins, can delete it or bring it back.")
			}
		}
	}
	return nil
}

// mayRelease is whether the viewer may end someone else's check-out of a file.
func (v *viewer) mayRelease(file *row) bool {
	if project, _ := file.values["project_id"].(string); project != "" {
		return authz.CanInBook(v.in(project), authz.ReleaseFile)
	}
	return authz.Can(v.role, authz.ReleaseCheckout)
}

// mayDeleteOthers is whether the viewer may delete what others wrote about
// what is in a scope.
func (v *viewer) mayDeleteOthers(in scope) bool {
	if project, _, ok := in.book(); ok {
		return authz.CanInBook(v.in(project), authz.DeleteComments)
	}
	return authz.Can(v.role, authz.ManageMembers)
}

// ownNew gives a new project its owner: whoever makes it, or the library's
// first owner for one the server makes itself.
func (s *Service) ownNew(ctx context.Context, q store.Queries, v *viewer, r *row, op Op, libraryID string, accepted, news *[]string) error {
	if r.exists {
		return nil
	}
	owner := v.userID
	if !op.derived {
		v.books.Own(r.id)
	} else {
		var err error
		if owner, err = q.FirstOwner(ctx, libraryID); err != nil {
			return fmt.Errorf("the library's first owner: %w", err)
		}
	}
	r.values["owner_id"], r.clocks["owner_id"] = owner, op.HLC
	*accepted, *news = append(*accepted, "owner_id"), append(*news, "owner_id")
	return nil
}

// knownProjects are the projects of a library whose privacy the viewer's
// access was read with.
func (s *Service) knownProjects(ctx context.Context, v *viewer, libraryID string) (map[string]bool, error) {
	books, err := s.st.ListBooks(ctx, libraryID)
	if err != nil {
		return nil, err
	}
	known := make(map[string]bool, len(books))
	for _, b := range books {
		if !b.Private || v.all || v.books.Knows(b.ID) {
			known[b.ID] = true
		}
	}
	return known, nil
}
