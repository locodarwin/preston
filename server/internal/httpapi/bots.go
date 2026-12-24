package httpapi

import (
	"net/http"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/httpapi/api"
	"github.com/locodarwin/preston/server/internal/syncer"
	"github.com/locodarwin/preston/server/internal/syncer/places"
)

func botJSON(b accounts.Bot) api.Bot {
	reach := placesJSON(b.Places)
	for _, id := range b.Notebooks {
		reach = append(reach, api.AgentPlace{NotebookId: id, Place: places.All})
	}
	out := api.Bot{Id: b.ID, Name: b.Name, Avatar: avatarPath(b.Avatar), Off: b.BotOffAt.Valid, CreatedAt: b.CreatedAt, Places: reach, Tokens: []api.ApiToken{}}
	for _, t := range b.Tokens {
		out.Tokens = append(out.Tokens, tokenJSON(accounts.Token{ApiToken: t, Reach: b.Reach}))
	}
	return out
}

// answerBot answers with a bot, or with what went wrong.
func (h *handlers) answerBot(w http.ResponseWriter, r *http.Request, status int, b accounts.Bot, err error) {
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, status, botJSON(b))
}

func (h *handlers) ListBots(w http.ResponseWriter, r *http.Request) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	list, err := h.acc.Bots(r.Context(), a.User.ID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	out := make([]api.Bot, len(list))
	for i, b := range list {
		out[i] = botJSON(b)
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handlers) CreateBot(w http.ResponseWriter, r *http.Request) {
	a := h.requireUser(w, r)
	var body api.CreateBotJSONRequestBody
	if a == nil || !h.decode(w, r, &body) {
		return
	}
	b, err := h.acc.CreateBot(r.Context(), a.User.ID, body.Name)
	h.answerBot(w, r, http.StatusCreated, b, err)
}

func (h *handlers) ChangeBot(w http.ResponseWriter, r *http.Request, botID string) {
	a := h.requireUser(w, r)
	var body api.ChangeBotJSONRequestBody
	if a == nil || !h.decode(w, r, &body) {
		return
	}
	c := accounts.BotChange{Name: body.Name, Off: body.Off}
	if body.Places != nil {
		reach := reachOf(false, nil, body.Places)
		c.Reach = &reach
	}
	if grows, err := h.acc.BotGrows(r.Context(), a.User.ID, botID, c); err != nil {
		h.fail(w, r, err)
		return
	} else if grows && !h.requireRecentSignIn(w, r, a) {
		return
	}
	b, err := h.acc.ChangeBot(r.Context(), a.User.ID, botID, c, clientOf(r))
	h.answerBot(w, r, http.StatusOK, b, err)
}

func (h *handlers) DeleteBot(w http.ResponseWriter, r *http.Request, botID string) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	if err := h.acc.DeleteBot(r.Context(), a.User.ID, botID, clientOf(r)); err != nil {
		h.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handlers) SetBotAvatar(w http.ResponseWriter, r *http.Request, botID string) {
	a := h.requireUser(w, r)
	if a == nil || !h.mayChangePicture(w, a) {
		return
	}
	key, ok := h.uploadAvatar(w, r)
	if !ok {
		return
	}
	b, err := h.acc.SetBotAvatar(r.Context(), a.User.ID, botID, key)
	h.answerBot(w, r, http.StatusOK, b, err)
}

func (h *handlers) RemoveBotAvatar(w http.ResponseWriter, r *http.Request, botID string) {
	a := h.requireUser(w, r)
	if a == nil || !h.mayChangePicture(w, a) {
		return
	}
	b, err := h.acc.SetBotAvatar(r.Context(), a.User.ID, botID, "")
	h.answerBot(w, r, http.StatusOK, b, err)
}

func (h *handlers) CreateBotToken(w http.ResponseWriter, r *http.Request, botID string) {
	a := h.requireUser(w, r)
	var body api.CreateBotTokenJSONRequestBody
	if a == nil || !h.requireRecentSignIn(w, r, a) || !h.decode(w, r, &body) {
		return
	}
	t, secret, err := h.acc.CreateBotToken(r.Context(), a.User.ID, botID,
		accounts.TokenInput{Name: body.Name, CanWrite: body.CanWrite, ExpiresInDays: value(body.ExpiresInDays)}, clientOf(r))
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, api.NewApiToken{Token: tokenJSON(t), Secret: secret})
}

func (h *handlers) RevokeBotToken(w http.ResponseWriter, r *http.Request, botID, tokenID string) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	if err := h.acc.RevokeBotToken(r.Context(), a.User.ID, botID, tokenID, clientOf(r)); err != nil {
		h.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// runName is what an agent calls what it is doing, so that it is undone as one.
func runName(r *http.Request) string {
	name := []rune(r.Header.Get("Preston-Run"))
	return string(name[:min(len(name), 100)])
}

func runNotes(list []syncer.RunNote) []api.AgentRunNote {
	out := make([]api.AgentRunNote, len(list))
	for i, n := range list {
		out[i] = api.AgentRunNote{NotebookId: n.NotebookID, Id: n.ID, Name: n.Name, Made: n.Made}
	}
	return out
}

func runJSON(r syncer.Run) api.AgentRun {
	out := api.AgentRun{Id: r.ID, ActorId: r.Actor, Name: r.Name, StartedAt: r.StartedAt, LastAt: r.LastAt, More: r.More}
	if r.RuleID != "" {
		out.RuleId = &r.RuleID
	}
	if r.UndoneAt.Valid {
		out.UndoneAt = &r.UndoneAt.Time
	}
	out.Notes, out.Kept = runNotes(r.Notes), make([]api.AgentRunKept, len(r.Kept))
	for i, k := range r.Kept {
		out.Kept[i] = api.AgentRunKept{NotebookId: k.NotebookID, NoteId: k.NoteID, Name: k.Name, Entity: k.Entity, Why: k.Why}
	}
	return out
}

func (h *handlers) ListAgentRuns(w http.ResponseWriter, r *http.Request, params api.ListAgentRunsParams) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	actor := a.User.ID
	if params.BotId != nil {
		actor = *params.BotId
	}
	list, next, err := h.sync.Runs(r.Context(), a.User.ID, actor, value(params.Rules), value(params.After))
	if err != nil {
		h.fail(w, r, err)
		return
	}
	out := api.AgentRunPage{Items: make([]api.AgentRun, len(list))}
	for i, one := range list {
		out.Items[i] = runJSON(one)
	}
	if next != "" {
		out.Next = &next
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handlers) UndoAgentRunsSince(w http.ResponseWriter, r *http.Request, runID string) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	done, err := h.sync.UndoSince(r.Context(), a.User.ID, runID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, api.UndoneRuns{Runs: done.Runs, Kept: done.Kept, More: done.More})
}

func (h *handlers) UndoAgentRun(w http.ResponseWriter, r *http.Request, runID string) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	run, err := h.sync.UndoRun(r.Context(), a.User.ID, runID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, runJSON(*run))
}
