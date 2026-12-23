package notify

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/mail"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
)

func (s *Service) footer() string {
	return "\n-- \nYou get this email because of your notification settings in Preston.\nChange them at " +
		s.baseURL + "/settings/notifications\n"
}

type ref struct {
	ID string `json:"id"`
}

// handleEmail emails one notification. A notification already emailed,
// or gone, or about something its user can no longer see, is not sent.
func (s *Service) handleEmail(ctx context.Context, payload []byte) error {
	var r ref
	if err := json.Unmarshal(payload, &r); err != nil {
		return err
	}
	n, err := s.st.GetNotification(ctx, r.ID)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && n.EmailedAt.Valid) {
		return nil
	}
	if err != nil {
		return err
	}
	u, err := s.st.GetUser(ctx, n.UserID)
	if err != nil {
		return err
	}
	// The notebook may have been set to the app only, or to nothing, since.
	if !PrefsOf(u).Outside(n.NotebookID) {
		return nil
	}
	ws, err := s.st.GetNotebook(ctx, n.NotebookID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	sees, err := s.stillSees(ctx, n)
	if err != nil || !sees {
		return err
	}
	link, err := s.noticeLink(ctx, n)
	if err != nil {
		return err
	}
	m := mail.Message{To: u.Email, Subject: n.Title, Text: s.emailText(n, s.notebookName(ctx, ws, n.UserID), link)}
	if err := s.mail.Send(ctx, m); err != nil {
		return err
	}
	// Sent is sent, even if the server is stopping meanwhile.
	return s.st.SetNotificationEmailed(context.WithoutCancel(ctx), sqlitedb.SetNotificationEmailedParams{ID: n.ID, Now: sql.NullTime{Time: s.now(), Valid: true}})
}

// emailText is a notification as a plain-text email: what happened, the
// comment where there is one, and a link to where it was said.
func (s *Service) emailText(n sqlitedb.Notification, notebook, link string) string {
	var b strings.Builder
	b.WriteString(n.Title + ".\n\n")
	switch Kind(n.Kind) {
	case Mention, NoteComment:
		for _, line := range strings.Split(n.Body, "\n") {
			b.WriteString("> " + line + "\n")
		}
		b.WriteString("\n")
	default:
		if n.Body != "" {
			b.WriteString(n.Body + "\n\n")
		}
	}
	fmt.Fprintf(&b, "Open %s: %s\n", notebook, link)
	b.WriteString(s.footer())
	return b.String()
}

// notebookName is what a notebook is called in an email to someone in it. A
// guest is not told what it is.
func (s *Service) notebookName(ctx context.Context, ws store.Notebook, userID string) string {
	m, err := s.st.GetMembership(ctx, sqlitedb.GetMembershipParams{NotebookID: ws.ID, UserID: userID})
	if err != nil || authz.Role(m.Role) == authz.Guest {
		return "Preston"
	}
	return ws.Name
}

// handleMail sends a message prepared in advance (security email, a failed backup).
func (s *Service) handleMail(ctx context.Context, payload []byte) error {
	var m mail.Message
	if err := json.Unmarshal(payload, &m); err != nil {
		return err
	}
	return s.mail.Send(ctx, m)
}

// SendTestEmail sends the user a message to prove email reaches them.
func (s *Service) SendTestEmail(ctx context.Context, userID string) error {
	u, err := s.st.GetUser(ctx, userID)
	if err != nil {
		return err
	}
	err = s.mail.Send(ctx, mail.Message{
		To: u.Email, Subject: "Preston test email",
		Text: "Hi " + u.Name + ",\n\nThis is the test email you asked for. If you can read it, Preston's email notifications reach you.\n" + s.footer(),
	})
	if err != nil {
		s.log.Warn("test email failed", "user", userID, "err", err)
		return apperr.New(apperr.Unavailable, "Preston could not send the email. The server log says why.")
	}
	return nil
}
