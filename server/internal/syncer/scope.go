package syncer

// Who sees a row. Every row has a scope: a subnotebook (whoever has a role in it),
// one person, the notebook's members, or everyone. A row says its own, or takes
// that of the row it hangs off: a comment its note's, wherever that note is
// now. A note's is its subnotebook, or the person whose Unfiled it is in. What each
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

// scope says who sees a row, as the change log keeps it: a subnotebook's ID,
// store.PrivateScope of one person, everyone, or empty for the notebook's
// members (null in the log).
type scope string

const (
	members scope = ""
	// everyone marks rows every member sees, guests too (a notebook's themes).
	everyone scope = "*"
)

// subnotebook is the subnotebook a scope names, if it is one.
func (s scope) subnotebook() (string, bool) {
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

// level is what the viewer may do with what is in a subnotebook.
func (v *viewer) level(subnotebookID string) authz.Level { return v.in(subnotebookID).Level() }

// in is the viewer's role in a subnotebook.
func (v *viewer) in(subnotebookID string) authz.SubnotebookRole {
	if v.all {
		return authz.SubnotebookOwner
	}
	return v.subnotebooks.In(subnotebookID)
}

// sees reports whether the viewer may read a row in a scope.
func (v *viewer) sees(s scope) bool {
	if v.all {
		return true
	}
	if s == everyone {
		return v.only == nil || v.only.shared
	}
	if subnotebook, ok := s.subnotebook(); ok {
		return v.level(subnotebook) >= authz.See
	}
	if s != members {
		return s == unfiledOf(v.userID) && (v.only == nil || v.only.unfiled)
	}
	return v.inNotebook()
}

// inNotebook is whether the viewer sees what belongs to the notebook itself:
// everyone in it but its guests.
func (v *viewer) inNotebook() bool {
	return authz.Can(v.role, authz.EditContent) && (v.only == nil || v.only.shared)
}

// ownScope is the scope a row says for itself, for an entity whose rows hang
// off no other.
func ownScope(e *entity, r *row) scope {
	if e.privateTo != "" {
		if who, ok := r.values[e.privateTo].(string); ok {
			return unfiledOf(who)
		}
	}
	subnotebook := r.id
	switch e.subnotebookOf {
	case "":
		if e.notebookWide {
			return everyone
		}
		return members
	case "id":
	default:
		subnotebook, _ = r.values[e.subnotebookOf].(string)
	}
	if subnotebook == "" {
		return members
	}
	return scope(subnotebook)
}

// scopeColumns are the columns a row's scope is read from.
func scopeColumns(e *entity) []string {
	var cols []string
	for _, c := range []string{e.parent, e.privateTo, e.subnotebookOf} {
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

// scopeRows reads rows by ID with only what their scope is read from: a note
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
func seenWhere(e *entity, v *viewer, notebookID, at string, live bool, depth int) (string, []any) {
	if e.parent != "" {
		above := entities[e.parentEntity]
		alias := "above" + strings.Repeat("_", depth)
		cond, args := seenWhere(above, v, notebookID, alias, live, depth+1)
		if cond == "" && !live {
			return "", nil
		}
		// Each row's parent is looked up by its key: a list of every parent
		// in the notebook (an IN of a subquery) was made again for every
		// note, so reading all of a large notebook's rows took the square of
		// its size.
		sub := "SELECT 1 FROM " + above.table + " " + alias + " WHERE " + alias + ".id = " + at + "." + e.parent + " AND " + alias + ".notebook_id = ?"
		if live {
			sub += " AND " + alias + ".deleted_at IS NULL"
		}
		if cond != "" {
			sub += " AND " + cond
		}
		return "EXISTS (" + sub + ")", append([]any{notebookID}, args...)
	}
	if v.all || e.notebookWide && v.sees(everyone) {
		return "", nil
	}
	if e.notebookWide {
		return "1 = 0", nil
	}
	cond, args := "", []any(nil)
	switch {
	case e.subnotebookOf != "":
		cond, args = seenInSubnotebook(v, at+"."+e.subnotebookOf)
	case !v.inNotebook():
		cond = "1 = 0"
	}
	if e.privateTo == "" {
		return cond, args
	}
	others := at + "." + e.privateTo + " IS NULL"
	if cond != "" {
		others += " AND " + cond
	}
	if v.only != nil && !v.only.unfiled {
		return "(" + others + ")", args
	}
	return "(" + at + "." + e.privateTo + " = ? OR " + others + ")", append([]any{v.userID}, args...)
}

// seenInSubnotebook is the condition for a row in the subnotebook a column names.
// Whether a subnotebook is private is asked of the subnotebook as it is when the rows
// are read: one made since the viewer was is not in their list.
func seenInSubnotebook(v *viewer, subnotebook string) (string, []any) {
	var ids []string
	v.subnotebooks.Listed(func(id string, role authz.SubnotebookRole) {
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
		given = subnotebook + " IN (" + marks(len(ids)) + ")"
	}
	conds := []string{given}
	if v.inNotebook() {
		conds = append(conds, subnotebook+" IS NULL")
	}
	if authz.InSubnotebook(v.role, false, false, authz.NotInSubnotebook).Level() >= authz.See {
		conds = append(conds, "EXISTS (SELECT 1 FROM subnotebooks open_ WHERE open_.id = "+subnotebook+" AND open_.private = FALSE)")
	}
	cond := "(" + strings.Join(conds, " OR ") + ")"
	if v.only != nil {
		// And only where the agent reaches, whatever its person does.
		in, reached := v.only.where(subnotebook)
		return "(" + in + " AND " + cond + ")", append(reached, args...)
	}
	return cond, args
}

// everyViewer is every member of a notebook as a viewer of it.
func everyViewer(ctx context.Context, q store.Queries, notebookID string) ([]*viewer, error) {
	people, err := access.Everyone(ctx, q, notebookID)
	if err != nil {
		return nil, err
	}
	out := make([]*viewer, len(people))
	for i, p := range people {
		out[i] = &viewer{userID: p.UserID, actor: p.UserID, role: p.Notebook, subnotebooks: p}
	}
	return out, nil
}
