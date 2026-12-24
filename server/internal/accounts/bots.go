package accounts

// Bots: agents with a name, a picture and tokens of their own, so that what they do shows
// as theirs. A bot belongs to one person, reaches only the places they tick for it, none at
// first, and never more than they do themselves at that moment (actsFor, in reach.go).

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"strings"

	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
	"github.com/locodarwin/preston/server/internal/syncer/places"
)

const (
	maxBots    = 25
	maxBotName = 60
)

// Bot is a bot with what it reaches and its tokens, those not revoked, the newest first.
type Bot struct {
	store.User
	Reach
	Tokens []sqlitedb.ApiToken
}

func theirs(userID string) sql.NullString { return sql.NullString{String: userID, Valid: true} }

// Bots lists someone's bots by name.
func (s *Service) Bots(ctx context.Context, userID string) ([]Bot, error) {
	return bots(ctx, s.st, userID)
}

func bots(ctx context.Context, q store.Queries, userID string) ([]Bot, error) {
	users, err := q.ListBots(ctx, theirs(userID))
	if err != nil {
		return nil, err
	}
	parts, err := q.ListUserAgentPlaces(ctx, userID)
	if err != nil {
		return nil, err
	}
	tokens, err := q.ListBotTokens(ctx, userID)
	if err != nil {
		return nil, err
	}
	out := make([]Bot, len(users))
	for i, u := range users {
		out[i] = Bot{User: u}
		for _, p := range parts {
			if p.BotID.String == u.ID {
				out[i].Add(p.NotebookID, places.Place{Kind: p.Kind, Subnotebook: p.SubnotebookID})
			}
		}
		for _, t := range tokens {
			if t.UserID == u.ID {
				out[i].Tokens = append(out[i].Tokens, t)
			}
		}
	}
	return out, nil
}

func (s *Service) bot(ctx context.Context, q store.Queries, userID, botID string) (Bot, error) {
	list, err := bots(ctx, q, userID)
	if err != nil {
		return Bot{}, err
	}
	i := slices.IndexFunc(list, func(b Bot) bool { return b.ID == botID })
	if i < 0 {
		return Bot{}, fail(NotFound, "No such bot.")
	}
	return list[i], nil
}

func botName(name string) (string, error) {
	if name = strings.TrimSpace(name); name == "" || len([]rune(name)) > maxBotName {
		return "", fail(Invalid, "Give the bot a name of up to %d characters.", maxBotName)
	}
	return name, nil
}

// CreateBot makes a bot, which reaches nothing and has no token yet.
func (s *Service) CreateBot(ctx context.Context, userID, name string) (Bot, error) {
	name, err := botName(name)
	if err != nil {
		return Bot{}, err
	}
	var out Bot
	err = s.st.InTx(ctx, func(q store.Queries) error {
		if err := q.LockUser(ctx, userID); err != nil {
			return err
		}
		list, err := q.ListBots(ctx, theirs(userID))
		if err != nil {
			return err
		}
		if len(list) >= maxBots {
			return fail(Invalid, "You can have %d bots at most. Delete one you no longer use.", maxBots)
		}
		id := newID()
		if err := q.CreateBot(ctx, sqlitedb.CreateBotParams{ID: id, Email: "bot-" + id + "@bot.invalid", Name: name, Now: store.Now(), OwnerID: theirs(userID)}); err != nil {
			return err
		}
		out, err = s.bot(ctx, q, userID, id)
		return err
	})
	return out, err
}

// BotChange is what to change about a bot; what is nil stays.
type BotChange struct {
	Name  *string
	Off   *bool
	Reach *Reach
}

// BotGrows is whether a change lets a bot do more than it can now, for which a recent
// sign-in is asked, as for a token.
func (s *Service) BotGrows(ctx context.Context, userID, botID string, c BotChange) (bool, error) {
	b, err := s.bot(ctx, s.st, userID, botID)
	return err == nil && c.Reach != nil && !b.holds(*c.Reach), err
}

// ChangeBot changes a bot's name or places, or switches it off or on. Off, none of its
// tokens do anything from that moment.
func (s *Service) ChangeBot(ctx context.Context, userID, botID string, c BotChange, by Client) (Bot, error) {
	var out Bot
	var user store.User
	grew := false
	err := s.st.InTx(ctx, func(q store.Queries) error {
		b, err := s.bot(ctx, q, userID, botID)
		if err != nil {
			return err
		}
		if user, err = q.GetUser(ctx, userID); err != nil {
			return err
		}
		now := store.Now()
		if c.Name != nil {
			name, err := botName(*c.Name)
			if err != nil {
				return err
			}
			if err := q.UpdateUserName(ctx, sqlitedb.UpdateUserNameParams{ID: b.ID, Name: name, Now: now}); err != nil {
				return err
			}
			b.Name = name
		}
		if c.Off != nil && *c.Off != b.BotOffAt.Valid {
			if err := q.SetBotOff(ctx, sqlitedb.SetBotOffParams{ID: b.ID, Now: now, OffAt: sql.NullTime{Time: now, Valid: *c.Off}}); err != nil {
				return err
			}
		}
		if c.Reach != nil {
			reach, err := s.stillThere(ctx, q, userID, b.Reach, *c.Reach)
			if err != nil {
				return err
			}
			if reach, err = s.checkReach(ctx, q, userID, reach); err != nil {
				return err
			}
			grew = !b.holds(reach)
			if err := setPlaces(ctx, q, sql.NullString{}, theirs(b.ID), reach.whole()); err != nil {
				return err
			}
			if _, err := record(ctx, q, userID, EventTokenReachChanged, "", b.Name, by, false, now); err != nil {
				return err
			}
		}
		out, err = s.bot(ctx, q, userID, botID)
		return err
	})
	if err != nil {
		return Bot{}, err
	}
	if grew && len(out.Tokens) > 0 {
		s.reachMail(ctx, user, Token{ApiToken: sqlitedb.ApiToken{Name: out.Name}})
	}
	if c.Name != nil {
		s.peopleChanged(ctx, userID)
	}
	return out, nil
}

// DeleteBot ends a bot and its tokens. What it did stays, under its name.
func (s *Service) DeleteBot(ctx context.Context, userID, botID string, by Client) error {
	err := s.st.InTx(ctx, func(q store.Queries) error {
		b, err := s.bot(ctx, q, userID, botID)
		if err != nil {
			return err
		}
		for _, t := range b.Tokens {
			if err := revokeBotToken(ctx, q, userID, b, t.ID, by); err != nil {
				return err
			}
		}
		if err := setPlaces(ctx, q, sql.NullString{}, theirs(b.ID), nil); err != nil {
			return err
		}
		return q.DeleteBot(ctx, sqlitedb.DeleteBotParams{ID: b.ID, Now: store.NullNow()})
	})
	if err == nil {
		s.peopleChanged(ctx, userID)
	}
	return err
}

// SetBotAvatar gives a bot a picture by its file key, or takes it away with an empty one.
func (s *Service) SetBotAvatar(ctx context.Context, userID, botID, key string) (Bot, error) {
	b, err := s.bot(ctx, s.st, userID, botID)
	if err != nil {
		return Bot{}, err
	}
	if b.Avatar.String != key {
		if err := s.st.SetUserAvatar(ctx, sqlitedb.SetUserAvatarParams{ID: b.ID, Avatar: sql.NullString{String: key, Valid: key != ""}, Now: store.Now()}); err != nil {
			return Bot{}, err
		}
		s.peopleChanged(ctx, userID)
	}
	return s.bot(ctx, s.st, userID, botID)
}

// CreateBotToken makes a token of a bot's, as CreateToken makes one of a person's. It
// reaches what the bot does.
func (s *Service) CreateBotToken(ctx context.Context, userID, botID string, in TokenInput, by Client) (Token, string, error) {
	var t Token
	var secret string
	var user store.User
	in.Reach = Reach{}
	err := s.st.InTx(ctx, func(q store.Queries) error {
		b, err := s.bot(ctx, q, userID, botID)
		if err != nil {
			return err
		}
		if user, err = q.GetUser(ctx, userID); err != nil {
			return err
		}
		if t, secret, _, err = s.makeTokenRow(ctx, q, b.ID, in); err != nil {
			return err
		}
		t.AllNotebooks, t.Reach = false, b.Reach
		if err := q.SetApiTokenAllNotebooks(ctx, sqlitedb.SetApiTokenAllNotebooksParams{ID: t.ID, AllNotebooks: false}); err != nil {
			return err
		}
		_, err = record(ctx, q, userID, EventTokenMade, "", b.Name+": "+t.Name, by, false, t.CreatedAt)
		return err
	})
	if err != nil {
		return Token{}, "", err
	}
	s.tokenMail(ctx, user, t.ApiToken)
	return t, secret, nil
}

// RevokeBotToken stops one of a bot's tokens working, at once.
func (s *Service) RevokeBotToken(ctx context.Context, userID, botID, tokenID string, by Client) error {
	return s.st.InTx(ctx, func(q store.Queries) error {
		b, err := s.bot(ctx, q, userID, botID)
		if err != nil {
			return err
		}
		return revokeBotToken(ctx, q, userID, b, tokenID, by)
	})
}

func revokeBotToken(ctx context.Context, q store.Queries, userID string, b Bot, tokenID string, by Client) error {
	now := store.Now()
	name, err := q.RevokeApiToken(ctx, sqlitedb.RevokeApiTokenParams{ID: tokenID, UserID: b.ID, Now: sql.NullTime{Time: now, Valid: true}})
	if errors.Is(err, sql.ErrNoRows) {
		return fail(NotFound, "No such token.")
	}
	if err != nil {
		return err
	}
	_, err = record(ctx, q, userID, EventTokenRevoked, "", b.Name+": "+name, by, false, now)
	return err
}
