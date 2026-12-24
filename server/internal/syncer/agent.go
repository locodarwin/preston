package syncer

// Who works with an API token: the person who made it, or a bot of theirs. Either goes
// with the person's own access as it is at that moment, narrowed to the places it was
// given, and never with more. A bot's work shows under the bot's name.

import (
	"context"
	"sync/atomic"

	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/syncer/places"
)

// Agent is who does what is done under a context, in the name of whom.
type Agent struct {
	// Owner is the person whose access it has, and Actor who it shows as: them, or a bot.
	Owner, Actor string
	// TokenID and Name are the token's, and Key what the agent calls this run, if anything.
	TokenID, Name, Key string
	// RuleID is the rule's, when it is one that does this (rules.go).
	RuleID string
	// Within are the places it reaches of a notebook, or whole for all of it.
	Within func(notebookID string) (given []places.Place, whole bool)
	// Kept, if set, gathers how many bytes were kept so that what it does can be undone.
	Kept *atomic.Int64
}

type agentKey struct{}

// WithAgent marks what is done under this context as an agent's.
func WithAgent(ctx context.Context, a *Agent) context.Context {
	return context.WithValue(ctx, agentKey{}, a)
}

// asPerson is a context in which someone does something themselves.
func asPerson(ctx context.Context) context.Context {
	return context.WithValue(ctx, agentKey{}, (*Agent)(nil))
}

func agentOf(ctx context.Context) *Agent {
	a, _ := ctx.Value(agentKey{}).(*Agent)
	return a
}

// viaOf is the name of the token something is done with, or "".
func viaOf(ctx context.Context) string {
	if a := agentOf(ctx); a != nil {
		return a.Name
	}
	return ""
}

// actorOf is who something someone does shows as.
func actorOf(ctx context.Context, userID string) string {
	if a := agentOf(ctx); a != nil && a.Owner == userID {
		return a.Actor
	}
	return userID
}

// reachRule is what an agent with places may do, for a refusal.
const reachRule = "This only reaches the places it was given."

// reach is what an agent reaches of a notebook, when that is not all of it.
type reach struct {
	subnotebooks    map[string]bool
	unfiled, shared bool
}

// narrow holds a viewer to what the agent it is reaches.
func (v *viewer) narrow(ctx context.Context, notebookID string) {
	a := agentOf(ctx)
	if a == nil || a.Owner != v.userID {
		return
	}
	v.actor = a.Actor
	given, whole := a.Within(notebookID)
	if whole {
		return
	}
	v.only = &reach{subnotebooks: map[string]bool{}}
	for _, p := range given {
		switch p.Kind {
		case places.Unfiled:
			v.only.unfiled = true
		case places.Shared:
			v.only.shared = true
		case places.Subnotebook:
			v.only.subnotebooks[p.Subnotebook] = true
		}
	}
	v.subnotebooks.Only(v.only.subnotebooks)
}

// personalRows are the kinds of row that are a person's own or the whole notebook's, which
// no bot and no agent with chosen places has. tokenRefuses keeps their endpoints from them.
var personalRows = []string{"dictionary_word", "saved_search", "favorite", "notebook_theme"}

// withoutPersonal is whether what is done under a context is by one of those.
func withoutPersonal(ctx context.Context, v *viewer) bool {
	a := agentOf(ctx)
	return a != nil && a.Owner == v.userID && (v.only != nil || a.Actor != a.Owner)
}

// where is the condition for a row in the subnotebook a column names, and its arguments.
// One in none is the notebook's own.
func (r *reach) where(subnotebook string) (string, []any) {
	ids := make([]any, 0, len(r.subnotebooks))
	for id := range r.subnotebooks {
		ids = append(ids, id)
	}
	cond := "1 = 0"
	if len(ids) > 0 {
		cond = subnotebook + " IN (" + marks(len(ids)) + ")"
	}
	if r.shared {
		cond = "(" + cond + " OR " + subnotebook + " IS NULL)"
	}
	return cond, ids
}

// kindRefusal is what someone hears who can't write a kind of row at all.
func (v *viewer) kindRefusal(e *entity) error {
	if v.only != nil && authz.Can(v.role, authz.EditContent) {
		return notAllowed(reachRule)
	}
	return guestRefusal(e)
}
