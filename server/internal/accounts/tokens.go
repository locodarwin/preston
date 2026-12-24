package accounts

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	mailer "github.com/locodarwin/preston/server/internal/mail"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
	"github.com/locodarwin/preston/server/internal/syncer/places"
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
	Name          string
	CanWrite      bool
	Reach         Reach
	ExpiresInDays int // 0 for never
}

// Token is an API token with what it reaches, when not AllNotebooks.
type Token struct {
	sqlitedb.ApiToken
	Reach
}

// CreateToken makes a token and returns it with its secret, which is never
// available again. The person is told by email.
func (s *Service) CreateToken(ctx context.Context, userID string, in TokenInput, c Client) (Token, string, error) {
	var t Token
	var secret string
	var user store.User
	err := s.st.InTx(ctx, func(q store.Queries) error {
		var err error
		if err = in.Reach.forToken(); err != nil {
			return err
		}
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
	reach, err := s.checkReach(ctx, q, userID, in.Reach)
	if err != nil {
		return none(err)
	}
	t.AllNotebooks, t.Reach = reach.Everything, reach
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

// setReach writes what a token reaches.
func setReach(ctx context.Context, q store.Queries, tokenID string, reach Reach) error {
	if err := q.SetApiTokenAllNotebooks(ctx, sqlitedb.SetApiTokenAllNotebooksParams{ID: tokenID, AllNotebooks: reach.Everything}); err != nil {
		return err
	}
	if err := q.DeleteApiTokenNotebooks(ctx, tokenID); err != nil {
		return err
	}
	for _, ws := range reach.Notebooks {
		if err := q.InsertApiTokenNotebook(ctx, sqlitedb.InsertApiTokenNotebookParams{TokenID: tokenID, NotebookID: ws}); err != nil {
			return err
		}
	}
	return setPlaces(ctx, q, sql.NullString{String: tokenID, Valid: true}, sql.NullString{}, reach.Places)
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
	by := map[string]Reach{}
	for _, r := range reach {
		b := by[r.TokenID]
		b.Notebooks = append(b.Notebooks, r.NotebookID)
		by[r.TokenID] = b
	}
	parts, err := q.ListUserAgentPlaces(ctx, userID)
	if err != nil {
		return nil, err
	}
	for _, p := range parts {
		if p.TokenID.Valid {
			b := by[p.TokenID.String]
			b.Places = append(b.Places, Place{p.NotebookID, places.Place{Kind: p.Kind, Subnotebook: p.SubnotebookID}})
			by[p.TokenID.String] = b
		}
	}
	out := make([]Token, len(list))
	for i, t := range list {
		out[i] = Token{ApiToken: t, Reach: by[t.ID]}
		if t.AllNotebooks {
			out[i].Reach = Reach{Everything: true}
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

// SetTokenReach changes what one of the person's tokens reaches. The secret stays, and so does
// whether it may write.
func (s *Service) SetTokenReach(ctx context.Context, userID, tokenID string, reach Reach, c Client) (Token, error) {
	var t Token
	var user store.User
	grew := false
	err := s.st.InTx(ctx, func(q store.Queries) error {
		var err error
		if user, err = q.GetUser(ctx, userID); err != nil {
			return err
		}
		t, grew, err = s.setTokenReach(ctx, q, userID, tokenID, reach)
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

// ReachGrows reports whether a change to what a token reaches would let it
// reach something it doesn't now: that asks for a recent sign-in, as making a
// token does, while narrowing one never does.
func (s *Service) ReachGrows(ctx context.Context, userID, tokenID string, reach Reach) (bool, error) {
	row, err := s.st.GetApiToken(ctx, sqlitedb.GetApiTokenParams{ID: tokenID, UserID: userID})
	if errors.Is(err, sql.ErrNoRows) {
		return false, fail(NotFound, "No such token.")
	}
	if err != nil {
		return false, err
	}
	return s.grows(ctx, s.st, row, reach)
}

// grows reports whether a reach goes beyond what a token reaches now.
func (s *Service) grows(ctx context.Context, q store.Queries, t sqlitedb.ApiToken, reach Reach) (bool, error) {
	if t.AllNotebooks {
		return false, nil
	}
	now, err := tokenReach(ctx, q, t.ID)
	return !now.holds(reach), err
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
		Text: "Hi " + user.Name + ",\n\nThe API token \"" + t.Name + "\" of your account was just changed to reach more than before. If this was not you, revoke it now:\n\n" +
			s.cfg.BaseURL + "/settings/tokens\n",
	}); err != nil {
		s.log.Warn("API token email not sent", "err", err)
	}
}

func (s *Service) setTokenReach(ctx context.Context, q store.Queries, userID, tokenID string, reach Reach) (Token, bool, error) {
	row, err := q.GetApiToken(ctx, sqlitedb.GetApiTokenParams{ID: tokenID, UserID: userID})
	if errors.Is(err, sql.ErrNoRows) {
		return Token{}, false, fail(NotFound, "No such token.")
	}
	if err != nil {
		return Token{}, false, err
	}
	if err := reach.forToken(); err != nil {
		return Token{}, false, err
	}
	reach, err = s.checkReach(ctx, q, userID, reach)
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
	row.AllNotebooks = reach.Everything
	return Token{ApiToken: row, Reach: reach}, grew, nil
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
	auth, err := s.actsFor(ctx, t)
	if err != nil || auth == nil {
		return nil, cmp.Or(err, refused)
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
