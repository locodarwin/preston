package httpapi

import (
	"net/http"

	"github.com/locodarwin/preston/server/internal/httpapi/api"
	"github.com/locodarwin/preston/server/internal/syncer"
)

func ruleJSON(r syncer.Rule) api.Rule {
	return api.Rule{Id: r.ID, NotebookId: r.NotebookID, Event: r.Event, EventValue: r.EventValue, EventName: r.EventName,
		Action: r.Action, ActionValue: r.ActionValue, ActionName: r.ActionName, Enabled: r.Enabled, CreatedAt: r.CreatedAt}
}

func ruleSaid(b api.RuleSaid) syncer.Rule {
	return syncer.Rule{NotebookID: b.NotebookId, Event: string(b.Event), EventValue: value(b.EventValue), Action: string(b.Action), ActionValue: value(b.ActionValue)}
}

func (h *handlers) ListRules(w http.ResponseWriter, r *http.Request) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	list, err := h.sync.Rules(r.Context(), a.User.ID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	out := make([]api.Rule, len(list))
	for i, one := range list {
		out[i] = ruleJSON(one)
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handlers) CreateRule(w http.ResponseWriter, r *http.Request) {
	a := h.requireUser(w, r)
	var body api.CreateRuleJSONRequestBody
	if a == nil || !h.decode(w, r, &body) {
		return
	}
	made, err := h.sync.CreateRule(r.Context(), a.User.ID, ruleSaid(body))
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, ruleJSON(*made))
}

func (h *handlers) PreviewRule(w http.ResponseWriter, r *http.Request) {
	a := h.requireUser(w, r)
	var body api.PreviewRuleJSONRequestBody
	if a == nil || !h.decode(w, r, &body) {
		return
	}
	notes, more, err := h.sync.PreviewRule(r.Context(), a.User.ID, ruleSaid(body))
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"notes": runNotes(notes), "more": more})
}

func (h *handlers) TurnRule(w http.ResponseWriter, r *http.Request, ruleID string) {
	a := h.requireUser(w, r)
	var body api.TurnRuleJSONRequestBody
	if a == nil || !h.decode(w, r, &body) {
		return
	}
	now, err := h.sync.TurnRule(r.Context(), a.User.ID, ruleID, body.Enabled)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, ruleJSON(*now))
}

func (h *handlers) DeleteRule(w http.ResponseWriter, r *http.Request, ruleID string) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	if err := h.sync.DeleteRule(r.Context(), a.User.ID, ruleID); err != nil {
		h.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
