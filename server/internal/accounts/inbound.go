package accounts

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/mail"
	"slices"
	"strings"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/keyfile"
	mailer "github.com/locodarwin/preston/server/internal/mail"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
)

// The private address each person can email notes to (package inbound reads the mailbox).

// maxEmailSenders is how many other addresses one takes mail from.
const maxEmailSenders = 10

// EmailIn is someone's address for emailing notes in.
type EmailIn struct {
	// Token is the part of the address that makes it theirs, or "" where it can't be
	// opened, and Problem says why.
	Token, Problem string
	// On says there is an address.
	On bool
	// Own is their own email address, which it always takes mail from, and Senders the
	// others.
	Own     string
	Senders []string
	Recent  []sqlitedb.InboundMail
}

// newInboundToken is 26 lowercase letters and digits, about 130 bits: lowercase because
// mail systems often change the case of an address.
func newInboundToken() string {
	const alphabet = "abcdefghijklmnopqrstuvwxyz234567"
	b := make([]byte, 26)
	_, _ = rand.Read(b)
	for i := range b {
		b[i] = alphabet[b[i]%32]
	}
	return string(b)
}

// InboundTokenHash is what an address is found by, so that the database holds the token
// itself only sealed.
func InboundTokenHash(token string) string { return hashToken(token) }

func inboundPurpose(userID string) string { return "email in " + userID }

// EmailIn is someone's address and the mail to it lately.
func (s *Service) EmailIn(ctx context.Context, userID string) (EmailIn, error) {
	out := EmailIn{Senders: []string{}}
	user, err := s.st.GetUser(ctx, userID)
	if err != nil {
		return out, err
	}
	out.Own = user.Email
	if out.Recent, err = s.st.ListInboundMail(ctx, userID); err != nil {
		return out, err
	}
	a, err := s.st.GetInboundAddress(ctx, userID)
	if errors.Is(err, sql.ErrNoRows) {
		return out, nil
	}
	if err != nil {
		return out, err
	}
	out.On = true
	_ = json.Unmarshal([]byte(a.Senders), &out.Senders)
	if s.cfg.Secrets == nil {
		out.Problem = "This server has no key to open the address with."
		return out, nil
	}
	out.Token, err = s.cfg.Secrets.Open(a.Token, inboundPurpose(userID))
	if errors.Is(err, keyfile.ErrUnreadable) {
		out.Problem = "The address can't be shown: it was sealed with a key this Preston doesn't have, as when the database was restored on another server. Mail to it still makes notes. To see an address here again, make a new one."
		return out, nil
	}
	return out, err
}

// NewEmailIn gives someone an address, in place of the one they had, which ends at once.
// It goes in the security log and they are told by email, since mail to it adds to their
// notes.
func (s *Service) NewEmailIn(ctx context.Context, userID string, c Client) error {
	if s.cfg.Secrets == nil {
		return fail(apperr.Unavailable, "This server has no key to seal the address with.")
	}
	token := newInboundToken()
	sealed, err := s.cfg.Secrets.Seal(token, inboundPurpose(userID))
	if err != nil {
		return fmt.Errorf("sealing an address: %w", err)
	}
	var user store.User
	err = s.st.InTx(ctx, func(q store.Queries) error {
		var err error
		if user, err = q.GetUser(ctx, userID); err != nil {
			return err
		}
		now := store.Now()
		if err := q.PutInboundAddress(ctx, sqlitedb.PutInboundAddressParams{UserID: userID, Token: sealed, TokenHash: InboundTokenHash(token), Now: now}); err != nil {
			return err
		}
		_, err = record(ctx, q, userID, EventEmailInMade, "", "", c, false, now)
		return err
	})
	if err != nil {
		return err
	}
	if err := s.mail.Send(ctx, mailer.Message{
		To:      user.Email,
		Subject: "A new address for emailing notes to Preston",
		Text: "Hi " + user.Name + ",\n\nAn address that turns email into notes was just made for your account. If this wasn't you, sign in and turn it off, and check your recent activity:\n\n" +
			s.cfg.BaseURL + "/settings/email\n",
	}); err != nil {
		// The address is made, and is in the security log; that is enough.
		s.log.Warn("email address notice not sent", "err", err)
	}
	return nil
}

// cleanSenders is a list of senders as stored: lowercase, bare addresses, each once,
// without the person's own.
func cleanSenders(list []string, own string) ([]string, error) {
	out := []string{}
	for _, raw := range list {
		parsed, err := mail.ParseAddress(strings.TrimSpace(raw))
		if err != nil || len(parsed.Address) > 254 {
			return nil, fail(Invalid, "%q is not an email address.", clip(strings.TrimSpace(raw), 100))
		}
		address := strings.ToLower(parsed.Address)
		if !strings.EqualFold(address, own) && !slices.Contains(out, address) {
			out = append(out, address)
		}
	}
	if len(out) > maxEmailSenders {
		return nil, fail(Invalid, "It takes mail from %d others at most.", maxEmailSenders)
	}
	return out, nil
}

// EmailSendersAdded says whether a list of senders has any that someone's address doesn't
// take mail from yet.
func (s *Service) EmailSendersAdded(ctx context.Context, userID string, senders []string) (bool, error) {
	now, err := s.EmailIn(ctx, userID)
	if err != nil {
		return false, err
	}
	clean, err := cleanSenders(senders, now.Own)
	return slices.ContainsFunc(clean, func(x string) bool { return !slices.Contains(now.Senders, x) }), err
}

// SetEmailSenders changes whom someone's address takes mail from, besides themselves.
func (s *Service) SetEmailSenders(ctx context.Context, userID string, senders []string, c Client) error {
	return s.st.InTx(ctx, func(q store.Queries) error {
		user, err := q.GetUser(ctx, userID)
		if err != nil {
			return err
		}
		clean, err := cleanSenders(senders, user.Email)
		if err != nil {
			return err
		}
		raw, err := json.Marshal(clean)
		if err != nil {
			return err
		}
		n, err := q.SetInboundSenders(ctx, sqlitedb.SetInboundSendersParams{UserID: userID, Senders: string(raw)})
		if err != nil {
			return err
		}
		if n == 0 {
			return fail(NotFound, "Turn on the address first.")
		}
		_, err = record(ctx, q, userID, EventEmailInSenders, "", strings.Join(clean, ", "), c, false, store.Now())
		return err
	})
}

// EndEmailIn turns someone's address off, at once.
func (s *Service) EndEmailIn(ctx context.Context, userID string, c Client) error {
	return s.st.InTx(ctx, func(q store.Queries) error {
		if err := q.DeleteInboundAddress(ctx, userID); err != nil {
			return err
		}
		_, err := record(ctx, q, userID, EventEmailInEnded, "", "", c, false, store.Now())
		return err
	})
}
