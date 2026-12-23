package accounts

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/locodarwin/preston/server/internal/authz"
	mailer "github.com/locodarwin/preston/server/internal/mail"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
)

// API tokens: a person's way in for a script or
// another app. A token acts as its owner, and httpapi.tokenRefuses keeps it to
// the work itself, away from anything that manages the account.

// TokenPrefix starts every token, so a secret scanner can spot a leaked one.
const TokenPrefix = "preston_"

const (
	maxTokens       = 20
	maxTokenName    = 80
	tokenTouchEvery = time.Minute
)

// TokenInput is what a new token is to be.
type TokenInput struct {
	Name     string
	CanWrite bool
	// Notebooks are the ones it reaches; none for every notebook the
	// person is in, now and later.
	Notebooks     []string
	ExpiresInDays int // 0 for never
}

// Token is an API token with the notebooks it reaches.
type Token struct {
	sqlitedb.ApiToken
	// Notebooks are the ones it reaches, when not AllNotebooks.
	Notebooks []string
}

// CreateToken makes a token and returns it with its secret, which is never
// available again. The person is told by email.
func (s *Service) CreateToken(ctx context.Context, userID string, in TokenInput, c Client) (Token, string, error) {
	var t Token
	var secret string
	var user store.User
	err := s.st.InTx(ctx, func(q store.Queries) error {
		var err error
		t, secret, user, err = s.makeToken(ctx, q, userID, in, c)
		return err
	})
	if err != nil {
		return Token{}, "", err
	}
	s.tokenMail(ctx, user, t.ApiToken)
	return t, secret, nil
}

// makeToken makes a token inside a transaction, and logs it.
func (s *Service) makeToken(ctx context.Context, q store.Queries, userID string, in TokenInput, c Client) (Token, string, store.User, error) {
	t, secret, user, err := s.makeTokenRow(ctx, q, userID, in)
	if err != nil {
		return Token{}, "", store.User{}, err
	}
	if _, err := record(ctx, q, userID, EventTokenMade, "", t.Name, c, false, t.CreatedAt); err != nil {
		return Token{}, "", store.User{}, err
	}
	return t, secret, user, nil
}

// makeTokenRow is makeToken's checks and rows, without the log entry.
func (s *Service) makeTokenRow(ctx context.Context, q store.Queries, userID string, in TokenInput) (Token, string, store.User, error) {
	none := func(err error) (Token, string, store.User, error) { return Token{}, "", store.User{}, err }
	name := strings.TrimSpace(in.Name)
	if name == "" || len([]rune(name)) > maxTokenName {
		return none(fail(Invalid, "Give the token a name of up to 80 characters."))
	}
	if in.ExpiresInDays < 0 || in.ExpiresInDays > 3650 {
		return none(fail(Invalid, "A token can last up to 10 years, or never expire."))
	}
	random, _ := newToken()
	secret := TokenPrefix + random
	hash := hashToken(secret)
	now := store.Now()
	t := Token{ApiToken: sqlitedb.ApiToken{ID: newID(), UserID: userID, Name: name, TokenHash: hash, CanWrite: in.CanWrite, CreatedAt: now}}
	if in.ExpiresInDays > 0 {
		t.ExpiresAt = sql.NullTime{Time: now.AddDate(0, 0, in.ExpiresInDays), Valid: true}
	}
	user, err := q.GetUser(ctx, userID)
	if err != nil {
		return none(err)
	}
	reach, err := s.checkReach(ctx, q, userID, in.Notebooks)
	if err != nil {
		return none(err)
	}
	t.AllNotebooks, t.Notebooks = reach == nil, reach
	n, err := q.CountApiTokens(ctx, userID)
	if err != nil {
		return none(err)
	}
	if n >= maxTokens {
		return none(fail(Invalid, "You can have 20 tokens at most. Revoke one you no longer use."))
	}
	if err := q.InsertApiToken(ctx, sqlitedb.InsertApiTokenParams{
		ID: t.ID, UserID: userID, Name: name, TokenHash: hash, CanWrite: in.CanWrite,
		AllNotebooks: t.AllNotebooks, Now: now, ExpiresAt: t.ExpiresAt,
	}); err != nil {
		return none(err)
	}
	if err := setReach(ctx, q, t.ID, reach); err != nil {
		return none(err)
	}
	return t, secret, user, nil
}

// checkReach checks the notebooks a token is to reach: each one its
// person is in, named once. Nil means all of them, now and later; it
// sorts the rest.
func (s *Service) checkReach(ctx context.Context, q store.Queries, userID string, notebooks []string) ([]string, error) {
	if len(notebooks) == 0 {
		return nil, nil
	}
	out := slices.Clone(notebooks)
	slices.Sort(out)
	out = slices.Compact(out)
	for _, ws := range out {
		if _, _, err := s.access(ctx, q, userID, ws, authz.ViewNotebook); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// setReach writes the notebooks a token reaches, nil for all.
func setReach(ctx context.Context, q store.Queries, tokenID string, reach []string) error {
	if err := q.SetApiTokenAllNotebooks(ctx, sqlitedb.SetApiTokenAllNotebooksParams{ID: tokenID, AllNotebooks: reach == nil}); err != nil {
		return err
	}
	if err := q.DeleteApiTokenNotebooks(ctx, tokenID); err != nil {
		return err
	}
	for _, ws := range reach {
		if err := q.InsertApiTokenNotebook(ctx, sqlitedb.InsertApiTokenNotebookParams{TokenID: tokenID, NotebookID: ws}); err != nil {
			return err
		}
	}
	return nil
}

// tokenMail tells the person a token was made.
func (s *Service) tokenMail(ctx context.Context, user store.User, t sqlitedb.ApiToken) {
	// On this computer there is no mailbox: the security log has it.
	if s.cfg.Local {
		return
	}
	m := mailer.Message{
		To:      user.Email,
		Subject: "A new API token was made for your Preston account",
		Text: "Hi " + user.Name + ",\n\nAn API token named \"" + t.Name + "\" was just made for your account. It can act as you, so if this was not you, revoke it now in Settings, API tokens:\n\n" +
			s.cfg.BaseURL + "/settings/tokens\n",
	}
	if err := s.mail.Send(ctx, m); err != nil {
		// The token is made, and is in the security log; that is enough.
		s.log.Warn("API token email not sent", "err", err)
	}
}

// Tokens lists someone's tokens that are not revoked, newest first.
func (s *Service) Tokens(ctx context.Context, userID string) ([]Token, error) {
	return tokens(ctx, s.st, userID)
}

func tokens(ctx context.Context, q store.Queries, userID string) ([]Token, error) {
	list, err := q.ListApiTokens(ctx, userID)
	if err != nil {
		return nil, err
	}
	reach, err := q.ListUserApiTokenNotebooks(ctx, userID)
	if err != nil {
		return nil, err
	}
	by := map[string][]string{}
	for _, r := range reach {
		by[r.TokenID] = append(by[r.TokenID], r.NotebookID)
	}
	out := make([]Token, len(list))
	for i, t := range list {
		out[i] = Token{ApiToken: t}
		if !t.AllNotebooks {
			out[i].Notebooks = by[t.ID]
			if out[i].Notebooks == nil {
				out[i].Notebooks = []string{}
			}
		}
	}
	return out, nil
}

// RevokeToken stops one of the person's tokens working, at once.
func (s *Service) RevokeToken(ctx context.Context, userID, tokenID string, c Client) error {
	return s.st.InTx(ctx, func(q store.Queries) error {
		return revokeToken(ctx, q, userID, tokenID, c)
	})
}

// revokeToken revokes one of someone's tokens and logs it.
func revokeToken(ctx context.Context, q store.Queries, userID, tokenID string, c Client) error {
	now := store.Now()
	name, err := q.RevokeApiToken(ctx, sqlitedb.RevokeApiTokenParams{ID: tokenID, UserID: userID, Now: sql.NullTime{Time: now, Valid: true}})
	if errors.Is(err, sql.ErrNoRows) {
		return fail(NotFound, "No such token.")
	}
	if err != nil {
		return err
	}
	_, err = record(ctx, q, userID, EventTokenRevoked, "", name, c, false, now)
	return err
}

// SetTokenReach changes the notebooks one of the person's tokens reaches:
// none for all of them, now and later. The secret stays, and so does
// whether it may write.
func (s *Service) SetTokenReach(ctx context.Context, userID, tokenID string, notebooks []string, c Client) (Token, error) {
	var t Token
	var user store.User
	grew := false
	err := s.st.InTx(ctx, func(q store.Queries) error {
		var err error
		if user, err = q.GetUser(ctx, userID); err != nil {
			return err
		}
		t, grew, err = s.setTokenReach(ctx, q, userID, tokenID, notebooks)
		if err != nil {
			return err
		}
		_, err = record(ctx, q, userID, EventTokenReachChanged, "", t.Name, c, false, store.Now())
		return err
	})
	if err == nil && grew {
		s.reachMail(ctx, user, t)
	}
	return t, err
}

// ReachGrows reports whether a change to a token's notebooks would let it
// reach one it doesn't now: that asks for a recent sign-in, as making a
// token does, while narrowing one never does.
func (s *Service) ReachGrows(ctx context.Context, userID, tokenID string, notebooks []string) (bool, error) {
	row, err := s.st.GetApiToken(ctx, sqlitedb.GetApiTokenParams{ID: tokenID, UserID: userID})
	if errors.Is(err, sql.ErrNoRows) {
		return false, fail(NotFound, "No such token.")
	}
	if err != nil {
		return false, err
	}
	return s.grows(ctx, s.st, row, notebooks)
}

// grows reports whether notebooks (none for all) reach beyond what a token
// reaches now.
func (s *Service) grows(ctx context.Context, q store.Queries, t sqlitedb.ApiToken, notebooks []string) (bool, error) {
	if t.AllNotebooks {
		return false, nil
	}
	if len(notebooks) == 0 {
		return true, nil
	}
	now, err := q.ListApiTokenNotebooks(ctx, t.ID)
	if err != nil {
		return false, err
	}
	for _, ws := range notebooks {
		if !slices.Contains(now, ws) {
			return true, nil
		}
	}
	return false, nil
}

// reachMail tells someone that one of their tokens now
// reaches more notebooks than before, as making one tells them.
func (s *Service) reachMail(ctx context.Context, user store.User, t Token) {
	if s.cfg.Local {
		return
	}
	if err := s.mail.Send(ctx, mailer.Message{
		To:      user.Email,
		Subject: "An API token of yours now reaches more of Preston",
		Text: "Hi " + user.Name + ",\n\nThe API token \"" + t.Name + "\" of your account was just changed to reach more notebooks than before. If this was not you, revoke it now:\n\n" +
			s.cfg.BaseURL + "/settings/tokens\n",
	}); err != nil {
		s.log.Warn("API token email not sent", "err", err)
	}
}

func (s *Service) setTokenReach(ctx context.Context, q store.Queries, userID, tokenID string, notebooks []string) (Token, bool, error) {
	row, err := q.GetApiToken(ctx, sqlitedb.GetApiTokenParams{ID: tokenID, UserID: userID})
	if errors.Is(err, sql.ErrNoRows) {
		return Token{}, false, fail(NotFound, "No such token.")
	}
	if err != nil {
		return Token{}, false, err
	}
	reach, err := s.checkReach(ctx, q, userID, notebooks)
	if err != nil {
		return Token{}, false, err
	}
	grew, err := s.grows(ctx, q, row, reach)
	if err != nil {
		return Token{}, false, err
	}
	if err := setReach(ctx, q, tokenID, reach); err != nil {
		return Token{}, false, err
	}
	row.AllNotebooks = reach == nil
	return Token{ApiToken: row, Notebooks: reach}, grew, nil
}

// AuthenticateToken finds who a token acts as. One that is unknown, revoked or
// past its date is Unauthenticated, as is one whose owner has gone.
func (s *Service) AuthenticateToken(ctx context.Context, secret string) (*Authenticated, error) {
	refused := fail(Unauthenticated, "That API token is not valid, or has expired or been revoked.")
	if !strings.HasPrefix(secret, TokenPrefix) {
		return nil, refused
	}
	t, err := s.st.GetApiTokenByHash(ctx, hashToken(secret))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, refused
	}
	if err != nil {
		return nil, err
	}
	now := store.Now()
	if t.ExpiresAt.Valid && !t.ExpiresAt.Time.After(now) {
		return nil, refused
	}
	user, err := s.st.GetUser(ctx, t.UserID)
	if err != nil {
		return nil, err
	}
	if user.DeletedAt.Valid {
		return nil, refused
	}
	auth := &Authenticated{User: user, Token: &t}
	if !t.AllNotebooks {
		if auth.Reach, err = s.st.ListApiTokenNotebooks(ctx, t.ID); err != nil {
			return nil, err
		}
	}
	if !t.LastUsedAt.Valid || now.Sub(t.LastUsedAt.Time) > tokenTouchEvery {
		if err := s.st.TouchApiToken(ctx, sqlitedb.TouchApiTokenParams{
			ID: t.ID, Now: sql.NullTime{Time: now, Valid: true}, Before: sql.NullTime{Time: now.Add(-tokenTouchEvery), Valid: true},
		}); err != nil && !s.canWait(err) {
			return nil, err
		}
	}
	return auth, nil
}
