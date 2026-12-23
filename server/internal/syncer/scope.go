package syncer

// Who sees a row. Every row has a scope: a part of a project (whoever's role
// in it has that part), the library's members, everyone, or one person. A row
// says its own, or takes that of the row it hangs off: a comment its page's,
// a page its space's. What each role does with each part is authz's table;
// here is only which part a row is in.

import (
	"context"
	"database/sql"
	"maps"
	"slices"
	"strings"

	"github.com/locodarwin/preston/server/internal/access"
	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/store"
)

// scope says who sees a row, as the change log keeps it in project_id:
// "<project>/<part>", store.PrivateScope of one person, everyone, or empty
// for the library's members (null in the log).
type scope string

const (
	members scope = ""
	// everyone marks rows every member sees, guests too (a library's themes).
	everyone scope = "*"
)

func bookScope(projectID string, part authz.Part) scope {
	return scope(projectID + "/" + string(part))
}

// book is the project and the part a scope names, if it is one of a book.
func (s scope) book() (projectID string, part authz.Part, ok bool) {
	projectID, p, ok := strings.Cut(string(s), "/")
	return projectID, authz.Part(p), ok
}

// null is a scope as a column holds it.
func (s scope) null() sql.NullString {
	return sql.NullString{String: string(s), Valid: s != members}
}

// level is what the viewer may do with a part of a project.
func (v *viewer) level(projectID string, part authz.Part) authz.Level {
	return authz.InPart(v.role, v.in(projectID), part)
}

// in is the viewer's role in a project.
func (v *viewer) in(projectID string) authz.BookRole {
	if v.all {
		return authz.BookOwner
	}
	return v.books.In(projectID)
}

// sees reports whether the viewer may read a row in a scope.
func (v *viewer) sees(s scope) bool {
	if s == everyone {
		return true
	}
	if strings.HasPrefix(string(s), store.PrivatePrefix) {
		return string(s) == store.PrivateScope(v.userID)
	}
	if project, part, ok := s.book(); ok {
		return v.level(project, part) >= authz.See
	}
	return v.inLibrary()
}

// inLibrary is whether the viewer sees what belongs to the library itself:
// everyone in it but its guests.
func (v *viewer) inLibrary() bool { return authz.Can(v.role, authz.EditContent) }

// partOf is the part of a project a row is in.
func partOf(e *entity, r *row) authz.Part {
	if e.partBy == "" {
		return e.part
	}
	for _, p := range e.partOf {
		if r.values[e.partBy] == p.value {
			return p.part
		}
	}
	return e.part
}

// ownScope is the scope a row says for itself, for an entity whose rows hang
// off no other.
func ownScope(e *entity, r *row) scope {
	if e.privateTo != "" {
		if who, ok := r.values[e.privateTo].(string); ok {
			return scope(store.PrivateScope(who))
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
	return bookScope(project, partOf(e, r))
}

// scopeColumns are the columns a row's scope is read from.
func scopeColumns(e *entity) []string {
	var cols []string
	for _, c := range []string{e.parent, e.privateTo, e.projectOf, e.partBy} {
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
	cond, args := seenInBooks(e, v, at)
	if e.privateTo == "" {
		return cond, args
	}
	others := at + "." + e.privateTo + " IS NULL"
	if cond != "" {
		others += " AND " + cond
	}
	return "(" + at + "." + e.privateTo + " = ? OR " + others + ")", append([]any{v.userID}, args...)
}

// seenInBooks is seenWhere for an entity's own project and part.
func seenInBooks(e *entity, v *viewer, at string) (string, []any) {
	if v.all || e.libraryWide {
		return "", nil
	}
	if e.projectOf == "" {
		if v.inLibrary() {
			return "", nil
		}
		return "1 = 0", nil
	}
	project := at + "." + e.projectOf
	if len(e.partOf) == 0 {
		return seenPart(v, project, e.part)
	}
	var conds []string
	var args, values []any
	either := func(cond string, given []any, part authz.Part) {
		seen, more := seenPart(v, project, part)
		conds = append(conds, cond+" AND "+seen)
		args = append(append(args, given...), more...)
	}
	for _, p := range e.partOf {
		either(at+"."+e.partBy+" = ?", []any{p.value}, p.part)
		values = append(values, p.value)
	}
	either(at+"."+e.partBy+" NOT IN ("+marks(len(values))+")", values, e.part)
	return "(" + strings.Join(conds, " OR ") + ")", args
}

// seenPart is the condition for a row in a part of the project a column
// names. Whether a project is private is asked of the project as it is when
// the rows are read: one made since the viewer was is not in their list.
func seenPart(v *viewer, project string, part authz.Part) (string, []any) {
	var ids []string
	v.books.Listed(func(id string, role authz.BookRole) {
		if authz.InPart(v.role, role, part) >= authz.See {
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
	if authz.InPart(v.role, authz.InBook(v.role, false, false, authz.NotInBook), part) >= authz.See {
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
		out[i] = &viewer{userID: p.UserID, role: p.Library, books: p}
	}
	return out, nil
}

// heldBack are the fields of an entity in a project that the viewer is not
// told of, where they see the row. They get each as it is in a row with
// nothing there.
func (v *viewer) heldBack(e *entity, projectID string) []string {
	if v.all {
		return nil
	}
	switch e.name {
	case "project":
		// That a book is in a series, or third in one, says that there are
		// others.
		if v.level(projectID, authz.Series) < authz.See {
			return []string{"series_id", "series_number"}
		}
	case "space":
		// Nor whose bible its pages went to.
		if projectID != "" && v.level(projectID, authz.Series) < authz.See {
			return []string{"moved_to_id"}
		}
	case "section":
		if !authz.CanInBook(v.in(projectID), authz.ReadSynopses) {
			return []string{"synopsis"}
		}
	}
	return nil
}

// show is a row as the viewer receives it.
func (v *viewer) show(e *entity, r *row) Row {
	out := r.snapshot(e)
	project := r.id
	if e.projectOf != "id" {
		project, _ = r.values[e.projectOf].(string)
	}
	held := v.heldBack(e, project)
	if len(held) == 0 {
		return out
	}
	out.Clocks = maps.Clone(out.Clocks)
	for _, name := range held {
		out.Fields[name], _ = defaultOf(e.field(name))
		delete(out.Clocks, name)
	}
	return out
}
