package syncer

// Who sees a row. Every row has a scope: a project (whoever has a role in it),
// one person, the library's members, or everyone. A row says its own, or takes
// that of the row it hangs off: a comment its page's, wherever that page is
// now. A page's is its project, or the person whose Unfiled it is in. What each
// role may do is authz's table; here is only what a row is in.

import (
	"context"
	"database/sql"
	"slices"
	"strings"

	"github.com/locodarwin/preston/server/internal/access"
	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/store"
)

// scope says who sees a row, as the change log keeps it: a project's ID,
// store.PrivateScope of one person, everyone, or empty for the library's
// members (null in the log).
type scope string

const (
	members scope = ""
	// everyone marks rows every member sees, guests too (a library's themes).
	everyone scope = "*"
)

// project is the project a scope names, if it is one.
func (s scope) project() (string, bool) {
	if s == members || s == everyone || strings.HasPrefix(string(s), store.PrivatePrefix) {
		return "", false
	}
	return string(s), true
}

// unfiledOf is the scope of what is in someone's Unfiled.
func unfiledOf(userID string) scope { return scope(store.PrivateScope(userID)) }

// null is a scope as a column holds it.
func (s scope) null() sql.NullString {
	return sql.NullString{String: string(s), Valid: s != members}
}

// level is what the viewer may do with what is in a project.
func (v *viewer) level(projectID string) authz.Level { return v.in(projectID).Level() }

// in is the viewer's role in a project.
func (v *viewer) in(projectID string) authz.ProjectRole {
	if v.all {
		return authz.ProjectOwner
	}
	return v.projects.In(projectID)
}

// sees reports whether the viewer may read a row in a scope.
func (v *viewer) sees(s scope) bool {
	if v.all || s == everyone {
		return true
	}
	if project, ok := s.project(); ok {
		return v.level(project) >= authz.See
	}
	if s != members {
		return s == unfiledOf(v.userID)
	}
	return v.inLibrary()
}

// inLibrary is whether the viewer sees what belongs to the library itself:
// everyone in it but its guests.
func (v *viewer) inLibrary() bool { return authz.Can(v.role, authz.EditContent) }

// ownScope is the scope a row says for itself, for an entity whose rows hang
// off no other.
func ownScope(e *entity, r *row) scope {
	if e.privateTo != "" {
		if who, ok := r.values[e.privateTo].(string); ok {
			return unfiledOf(who)
		}
	}
	project := r.id
	switch e.projectOf {
	case "":
		if e.libraryWide {
			return everyone
		}
		return members
	case "id":
	default:
		project, _ = r.values[e.projectOf].(string)
	}
	if project == "" {
		return members
	}
	return scope(project)
}

// scopeColumns are the columns a row's scope is read from.
func scopeColumns(e *entity) []string {
	var cols []string
	for _, c := range []string{e.parent, e.privateTo, e.projectOf} {
		if c != "" && c != "id" {
			cols = append(cols, c)
		}
	}
	return cols
}

// scopeOf is a row's scope.
func scopeOf(ctx context.Context, q querier, dialect db.Dialect, e *entity, r *row) (scope, error) {
	scopes, err := scopesOf(ctx, q, dialect, e, []*row{r})
	return scopes[r.id], err
}

// scopesOf is the scope of each of an entity's rows, by ID, reading the rows
// they hang off all at once.
func scopesOf(ctx context.Context, q querier, dialect db.Dialect, e *entity, rows []*row) (map[string]scope, error) {
	out := make(map[string]scope, len(rows))
	if e.parent == "" {
		for _, r := range rows {
			out[r.id] = ownScope(e, r)
		}
		return out, nil
	}
	ids := map[string]bool{}
	var args []any
	for _, r := range rows {
		if id, _ := r.values[e.parent].(string); id != "" && !ids[id] {
			ids[id] = true
			args = append(args, id)
		}
	}
	if len(args) == 0 {
		return out, nil
	}
	above := entities[e.parentEntity]
	parents, err := scopeRows(ctx, q, dialect, above, args)
	if err != nil {
		return nil, err
	}
	scopes, err := scopesOf(ctx, q, dialect, above, parents)
	if err != nil {
		return nil, err
	}
	for _, r := range rows {
		id, _ := r.values[e.parent].(string)
		out[r.id] = scopes[id]
	}
	return out, nil
}

// scopeRows reads rows by ID with only what their scope is read from: a page
// can hold a megabyte of text.
func scopeRows(ctx context.Context, q querier, dialect db.Dialect, e *entity, ids []any) ([]*row, error) {
	cols := scopeColumns(e)
	rows, err := q.QueryContext(ctx, rebind(dialect, "SELECT "+strings.Join(append([]string{"id"}, cols...), ", ")+
		" FROM "+e.table+" WHERE id IN ("+marks(len(ids))+")"), ids...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []*row
	for rows.Next() {
		r := &row{values: map[string]any{}}
		held := make([]any, len(cols))
		dest := []any{&r.id}
		for i, name := range cols {
			if f := e.field(name); f.kind == kBool {
				held[i] = new(sql.NullBool)
			} else {
				held[i] = new(sql.NullString)
			}
			dest = append(dest, held[i])
		}
		if err := rows.Scan(dest...); err != nil {
			return nil, err
		}
		for i, name := range cols {
			switch v := held[i].(type) {
			case *sql.NullBool:
				r.values[name] = v.Bool
			case *sql.NullString:
				if v.Valid {
					r.values[name] = v.String
				}
			}
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// seenWhere is the condition, and its arguments, for the rows of an entity a
// viewer sees, or "" for all of them. at names the entity's table or its
// alias in the query, and depth keeps the aliases of the rows above apart.
// With live, a row that hangs off a deleted one is left out with it.
func seenWhere(e *entity, v *viewer, libraryID, at string, live bool, depth int) (string, []any) {
	if e.parent != "" {
		above := entities[e.parentEntity]
		alias := "above" + strings.Repeat("_", depth)
		cond, args := seenWhere(above, v, libraryID, alias, live, depth+1)
		if cond == "" && !live {
			return "", nil
		}
		// Each row's parent is looked up by its key: a list of every parent
		// in the library (an IN of a subquery) was made again for every
		// page, so reading all of a large library's rows took the square of
		// its size.
		sub := "SELECT 1 FROM " + above.table + " " + alias + " WHERE " + alias + ".id = " + at + "." + e.parent + " AND " + alias + ".library_id = ?"
		if live {
			sub += " AND " + alias + ".deleted_at IS NULL"
		}
		if cond != "" {
			sub += " AND " + cond
		}
		return "EXISTS (" + sub + ")", append([]any{libraryID}, args...)
	}
	if v.all || e.libraryWide {
		return "", nil
	}
	cond, args := "", []any(nil)
	switch {
	case e.projectOf != "":
		cond, args = seenInProject(v, at+"."+e.projectOf)
	case !v.inLibrary():
		cond = "1 = 0"
	}
	if e.privateTo == "" {
		return cond, args
	}
	others := at + "." + e.privateTo + " IS NULL"
	if cond != "" {
		others += " AND " + cond
	}
	return "(" + at + "." + e.privateTo + " = ? OR " + others + ")", append([]any{v.userID}, args...)
}

// seenInProject is the condition for a row in the project a column names.
// Whether a project is private is asked of the project as it is when the rows
// are read: one made since the viewer was is not in their list.
func seenInProject(v *viewer, project string) (string, []any) {
	var ids []string
	v.projects.Listed(func(id string, role authz.ProjectRole) {
		if role.Level() >= authz.See {
			ids = append(ids, id)
		}
	})
	slices.Sort(ids)
	args := make([]any, len(ids))
	for i, id := range ids {
		args[i] = id
	}
	given := "1 = 0"
	if len(ids) > 0 {
		given = project + " IN (" + marks(len(ids)) + ")"
	}
	conds := []string{given}
	if v.inLibrary() {
		conds = append(conds, project+" IS NULL")
	}
	if authz.InProject(v.role, false, false, authz.NotInProject).Level() >= authz.See {
		conds = append(conds, "EXISTS (SELECT 1 FROM projects open_ WHERE open_.id = "+project+" AND open_.private = FALSE)")
	}
	return "(" + strings.Join(conds, " OR ") + ")", args
}

// everyViewer is every member of a library as a viewer of it.
func everyViewer(ctx context.Context, q store.Queries, libraryID string) ([]*viewer, error) {
	people, err := access.Everyone(ctx, q, libraryID)
	if err != nil {
		return nil, err
	}
	out := make([]*viewer, len(people))
	for i, p := range people {
		out[i] = &viewer{userID: p.UserID, role: p.Library, projects: p}
	}
	return out, nil
}
