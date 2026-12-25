package syncer

// Which notes' recordings may be sent away to be turned into text (package asking). It is asked
// of the database each time, from who sees what now and who has turned it on for where it goes
// now.

import (
	"context"

	"github.com/locodarwin/preston/server/internal/authz"
)

// sendable is the condition, and its arguments, for the notes that may be sent to a place:
// those out of the trash, in a notebook where that is on. What only one person sees, their
// Unfiled and a private subnotebook they own, needs their own word too.
func sendable(at, to string) (string, []any) {
	const on = "EXISTS (SELECT 1 FROM asking_consents c WHERE c.address = ? AND c.id = "
	return at + ".deleted_at IS NULL" +
		" AND EXISTS (SELECT 1 FROM notebooks b WHERE b.id = " + at + ".notebook_id AND b.deleted_at IS NULL)" +
		" AND " + on + at + ".notebook_id)" +
		" AND (" + at + ".unfiled_by IS NULL OR " + on + at + ".unfiled_by))" +
		" AND (" + at + ".subnotebook_id IS NULL OR EXISTS (SELECT 1 FROM subnotebooks p WHERE p.id = " + at + ".subnotebook_id" +
		" AND p.deleted_at IS NULL AND (p.private = FALSE OR " + on + "p.owner_id))))", []any{to, to, to}
}

// MaySend is whether someone sees a note and what is in it may be sent to a place.
func (s *Service) MaySend(ctx context.Context, userID, notebookID, noteID, to string) (bool, error) {
	if to == "" {
		return false, nil
	}
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return false, err
	}
	where, args := liveNotes(v, notebookID)
	may, more := sendable("notes", to)
	args = append(append(args, more...), noteID)
	d, n := s.st.DB(), 0
	err = d.QueryRowContext(ctx, rebind(d.Dialect, "SELECT COUNT(*) FROM notes WHERE "+where+" AND "+may+" AND notes.id = ?"), args...).Scan(&n)
	return n == 1, err
}

// RoleIn is someone's role in a notebook, or that there is no such notebook.
func (s *Service) RoleIn(ctx context.Context, userID, notebookID string) (authz.Role, error) {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return "", err
	}
	return v.role, nil
}
