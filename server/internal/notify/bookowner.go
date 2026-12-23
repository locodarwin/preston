package notify

// A book that goes to someone else: whose it was and whose it is are told, in
// the app and by email, unless they did it themselves.

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/locodarwin/preston/server/internal/jobs"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// BookHandedOver queues what people are told of it, inside the transaction
// that does it (syncer.SetHandOverNotice). The command that hands a book over
// queues it too, for the server that is running.
func BookHandedOver(ctx context.Context, q store.Queries, h syncer.HandedOver) error {
	now := store.Now()
	return jobs.Enqueue(ctx, q, jobBook, h, now, now)
}

func (s *Service) handleBook(ctx context.Context, payload []byte) error {
	var h syncer.HandedOver
	if err := json.Unmarshal(payload, &h); err != nil {
		return err
	}
	var told []string
	err := s.st.InTx(ctx, func(q store.Queries) error {
		var err error
		told, err = s.tellOwners(ctx, q, h)
		return err
	})
	if err == nil {
		s.poke(told...)
		s.jobs.Wake()
	}
	return err
}

func (s *Service) tellOwners(ctx context.Context, q store.Queries, h syncer.HandedOver) ([]string, error) {
	name := func(id string) (string, error) {
		u, err := q.GetUser(ctx, id)
		return u.Name, err
	}
	to, err := name(h.To)
	if err != nil {
		return nil, err
	}
	var list []Notice
	if h.From == h.To {
		list = append(list, Notice{UserID: h.From, LibraryID: h.Personal, Title: "Your book " + h.Name + " is in your personal library now",
			Body: "It is private, so it stayed with you and not with the library it was in."})
	} else if h.By != "" {
		by, err := name(h.By)
		if err != nil {
			return nil, err
		}
		list = append(list,
			Notice{UserID: h.From, LibraryID: h.LibraryID, ActorID: h.By, Title: by + " handed your book " + h.Name + " to " + to,
				Body: "You are still in it, as a co-author."},
			Notice{UserID: h.To, LibraryID: h.LibraryID, ActorID: h.By, Title: by + " made you the owner of " + h.Name,
				Body: "You decide who is in it now, and whether it is private."})
	} else {
		_, err := q.GetMembership(ctx, sqlitedb.GetMembershipParams{LibraryID: h.LibraryID, UserID: h.From})
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		if err == nil {
			list = append(list, Notice{UserID: h.From, LibraryID: h.LibraryID, Title: "Your book " + h.Name + " now belongs to " + to})
		} else if h.Personal != "" {
			list = append(list, Notice{UserID: h.From, LibraryID: h.Personal, Title: "A copy of " + h.Name + " is in your personal library",
				Body: "You are no longer in the library it was in. The book there goes on without you, and the two are not connected."})
		}
		list = append(list, Notice{UserID: h.To, LibraryID: h.LibraryID, Title: "You are now the owner of " + h.Name,
			Body: "You decide who is in it now, and whether it is private."})
	}
	var told []string
	for _, n := range list {
		if n.UserID == "" || n.UserID == n.ActorID {
			continue
		}
		u, err := q.GetUser(ctx, n.UserID)
		if errors.Is(err, sql.ErrNoRows) || err == nil && u.DeletedAt.Valid {
			continue
		}
		if err != nil {
			return nil, err
		}
		n.Kind = BookOwner
		// Always both: it may be the only word of it they get.
		if err := s.insert(ctx, q, &planned{Notice: n, channels: Channels{App: true, Email: true}}); err != nil {
			return nil, err
		}
		told = append(told, n.UserID)
	}
	return told, nil
}
