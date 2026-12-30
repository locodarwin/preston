package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"sync"
	"time"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/asking"
	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/httpapi/api"
)

// Turning voice notes into text (package asking). None of it is open to an API token (tokenRefuses).

// asks is who asks, where there is anything to ask, or answers and returns "".
func (h *handlers) asks(w http.ResponseWriter, r *http.Request) string {
	a := h.requireUser(w, r)
	if a == nil {
		return ""
	}
	if h.asking == nil {
		h.fail(w, r, apperr.New(apperr.Unavailable, "This server turns no speech into text."))
		return ""
	}
	return a.User.ID
}

func (h *handlers) GetAsking(w http.ResponseWriter, r *http.Request) {
	who := h.asks(w, r)
	if who == "" {
		return
	}
	st, err := h.asking.State(r.Context(), who)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	out := api.Asking{Speech: st.Speech, To: st.To, Own: st.Own}
	out.Notebooks = make([]struct {
		Id   string `json:"id"`
		Mine bool   `json:"mine"`
		On   bool   `json:"on"`
	}, len(st.Notebooks))
	for i, n := range st.Notebooks {
		out.Notebooks[i].Id, out.Notebooks[i].On, out.Notebooks[i].Mine = n.ID, n.On, n.Mine
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handlers) TurnOwnAsking(w http.ResponseWriter, r *http.Request) { h.turnAsking(w, r, "") }

func (h *handlers) TurnNotebookAsking(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId) {
	h.turnAsking(w, r, notebookID)
}

func (h *handlers) turnAsking(w http.ResponseWriter, r *http.Request, notebookID string) {
	who := h.asks(w, r)
	var body api.AskingTurn
	if who == "" || !h.decode(w, r, &body) {
		return
	}
	if err := h.asking.Turn(r.Context(), who, notebookID, body.On, body.To); err != nil {
		h.fail(w, r, err)
		return
	}
	noContent(w)
}

// setsAsking lets an admin of this Preston through, or answers.
func (h *handlers) setsAsking(w http.ResponseWriter, r *http.Request, recent bool) bool {
	who := h.asks(w, r)
	if who == "" {
		return false
	}
	if err := h.acc.InstanceAccess(r.Context(), who, authz.SetUpAsking); err != nil {
		h.fail(w, r, err)
		return false
	}
	return !recent || h.requireRecentSignIn(w, r, authOf(r))
}

func askingState(s asking.ModelState) api.AskingModelState {
	return api.AskingModelState{Address: s.Address, Model: s.Model, KeySaved: s.KeySaved, Problem: orNil(s.Problem), Fixed: s.Fixed}
}

func orNil(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func askingModel(in api.AskingModel) asking.Model {
	return asking.Model{Address: in.Address, Model: in.Model, Key: deref(in.Key)}
}

func (h *handlers) GetAskingSettings(w http.ResponseWriter, r *http.Request) {
	if !h.setsAsking(w, r, false) {
		return
	}
	st, err := h.asking.AdminState(r.Context())
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, askingState(st))
}

// SaveAskingSettings needs a recent sign-in, as a stolen session could otherwise point it
// elsewhere.
func (h *handlers) SaveAskingSettings(w http.ResponseWriter, r *http.Request) {
	var body api.AskingModel
	if !h.setsAsking(w, r, true) || !h.decode(w, r, &body) {
		return
	}
	st, err := h.asking.Save(r.Context(), askingModel(body))
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, askingState(st))
}

// TryAskingSettings has the server connect to an address someone typed, so it is held to
// what saving one is.
func (h *handlers) TryAskingSettings(w http.ResponseWriter, r *http.Request) {
	var body api.AskingModel
	if !h.setsAsking(w, r, true) || !h.decode(w, r, &body) {
		return
	}
	how, err := h.asking.Try(r.Context(), askingModel(body))
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, api.AskingTried{Ok: how.OK, Message: how.Message})
}

// pieces writes an answer line by line. Until the first line an error can still
// be answered as one.
type pieces struct {
	mu    sync.Mutex
	w     http.ResponseWriter
	stage piecesStage
	done  chan struct{} // closed when it ends
}

// piecesStage is how far an answer in pieces is.
type piecesStage int

const (
	piecesUnsent piecesStage = iota // an error can still be the whole answer
	piecesGoing
	piecesEnded
)

// stillAtWork is how often an empty line goes out while the server is at work, so that no proxy
// on the way takes it for gone.
const stillAtWork = 20 * time.Second

func answerInPieces(w http.ResponseWriter) *pieces {
	p := &pieces{w: w, done: make(chan struct{})}
	go func() {
		tick := time.NewTicker(stillAtWork)
		defer tick.Stop()
		for {
			select {
			case <-p.done:
				return
			case <-tick.C:
				_ = p.write([]byte("\n"))
			}
		}
	}()
	return p
}

func (p *pieces) write(line []byte) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.writeLocked(line)
}

func (p *pieces) writeLocked(line []byte) error {
	switch p.stage {
	case piecesEnded:
		return nil
	case piecesUnsent:
		h := p.w.Header()
		h.Set("Content-Type", "application/x-ndjson; charset=utf-8")
		h.Set("Cache-Control", "no-store")
		h.Set("X-Accel-Buffering", "no")
		p.w.WriteHeader(http.StatusOK)
		p.stage = piecesGoing
	}
	if _, err := p.w.Write(line); err != nil {
		return err
	}
	if err := http.NewResponseController(p.w).Flush(); err != nil && !errors.Is(err, http.ErrNotSupported) {
		return err
	}
	return nil
}

func (p *pieces) line(x api.AskingPiece) error {
	raw, err := json.Marshal(x)
	if err != nil {
		return err
	}
	return p.write(append(raw, '\n'))
}

// end is the last line, or the error itself where nothing was written yet.
func (p *pieces) end(h *handlers, r *http.Request, err error) {
	if p.endUnsent(err) {
		h.fail(p.w, r, err)
		return
	}
	last := api.AskingPiece{End: new(true)}
	if err != nil {
		message := "Something went wrong on the way. Try again."
		if e := (*apperr.Error)(nil); errors.As(err, &e) {
			message = e.Message
		} else if r.Context().Err() == nil {
			h.log.Error("answering", "err", err)
		}
		last = api.AskingPiece{Error: &message}
	}
	_ = p.line(last)
	p.mu.Lock()
	defer p.mu.Unlock()
	p.endLocked()
}

// endUnsent ends one that failed before anything of it was written, and says whether it was
// so. No empty line can come between the two.
func (p *pieces) endUnsent(err error) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if err == nil || p.stage != piecesUnsent {
		return false
	}
	p.endLocked()
	return true
}

func (p *pieces) endLocked() {
	p.stage = piecesEnded
	close(p.done)
}

// HearAttachment turns a recording into text. It can take as long as the recording is, so
// empty lines meanwhile keep the connection.
func (h *handlers) HearAttachment(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, attachmentID api.AttachmentId) {
	who := h.asks(w, r)
	if who == "" {
		return
	}
	p := answerInPieces(w)
	text, err := h.asking.Hear(r.Context(), who, notebookID, attachmentID)
	if err == nil {
		err = p.line(api.AskingPiece{Text: &text})
	}
	p.end(h, r, err)
}
