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

// Finding notes by meaning, asking them things and summing them up (package asking). None of
// it is open to an API token (tokenRefuses).

// asks is who asks, where there is anything to ask, or answers and returns "".
func (h *handlers) asks(w http.ResponseWriter, r *http.Request) string {
	a := h.requireUser(w, r)
	if a == nil {
		return ""
	}
	if h.asking == nil {
		h.fail(w, r, apperr.New(apperr.Unavailable, "This server has no language model."))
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
	out := api.Asking{Answers: st.Answers, Meaning: st.Meaning, Speech: st.Speech, To: st.To, Own: st.Own}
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

func askingState(s asking.SettingsState) api.AskingState {
	model := func(m asking.ModelState) api.AskingModelState {
		return api.AskingModelState{Address: m.Address, Model: m.Model, KeySaved: m.KeySaved, Problem: orNil(m.Problem), Fixed: m.Fixed}
	}
	return api.AskingState{Answers: model(s.Answers), Meaning: model(s.Meaning), Speech: model(s.Speech), Read: s.Read, Trouble: orNil(s.Trouble)}
}

func orNil(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func askingSettings(in api.AskingSettings) asking.Settings {
	model := func(m api.AskingModel) asking.Model {
		out := asking.Model{Address: m.Address, Model: m.Model}
		if m.Key != nil {
			out.Key = *m.Key
		}
		return out
	}
	return asking.Settings{Answers: model(in.Answers), Meaning: model(in.Meaning), Speech: model(in.Speech)}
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
	var body api.AskingSettings
	if !h.setsAsking(w, r, true) || !h.decode(w, r, &body) {
		return
	}
	st, err := h.asking.Save(r.Context(), askingSettings(body))
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, askingState(st))
}

// TryAskingSettings has the server connect to an address someone typed, so it is held to
// what saving one is.
func (h *handlers) TryAskingSettings(w http.ResponseWriter, r *http.Request) {
	var body api.AskingSettings
	if !h.setsAsking(w, r, true) || !h.decode(w, r, &body) {
		return
	}
	answers, meaning, speech, err := h.asking.Try(r.Context(), askingSettings(body))
	if err != nil {
		h.fail(w, r, err)
		return
	}
	var out struct {
		Answers *api.AskingTried `json:"answers,omitempty"`
		Meaning *api.AskingTried `json:"meaning,omitempty"`
		Speech  *api.AskingTried `json:"speech,omitempty"`
	}
	if answers.Message != "" {
		out.Answers = &api.AskingTried{Ok: answers.OK, Message: answers.Message}
	}
	if meaning.Message != "" {
		out.Meaning = &api.AskingTried{Ok: meaning.OK, Message: meaning.Message}
	}
	if speech.Message != "" {
		out.Speech = &api.AskingTried{Ok: speech.OK, Message: speech.Message}
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handlers) FindClose(w http.ResponseWriter, r *http.Request) {
	who := h.asks(w, r)
	var body api.FindCloseJSONRequestBody
	if who == "" || !h.decode(w, r, &body) {
		return
	}
	if body.NotebookId == "" {
		h.fail(w, r, apperr.New(apperr.Invalid, "Say which notebook."))
		return
	}
	found, err := h.asking.Close(r.Context(), who, body.NotebookId, deref(body.SubnotebookId), body.Words)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	var out struct {
		Items []api.CloseNote `json:"items"`
	}
	out.Items = make([]api.CloseNote, len(found))
	for i, f := range found {
		out.Items[i] = api.CloseNote{NoteId: f.NoteID, Words: f.Words, Paragraph: f.Link}
	}
	writeJSON(w, http.StatusOK, out)
}

// pieces writes an answer line by line as it comes. Until the first line an error can still
// be answered as one.
type pieces struct {
	mu    sync.Mutex
	w     http.ResponseWriter
	began bool
	done  chan struct{}
}

// stillAtWork is how often an empty line goes out while the model is quiet, so that no proxy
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
	select {
	case <-p.done:
		return nil
	default:
	}
	if !p.began {
		h := p.w.Header()
		h.Set("Content-Type", "application/x-ndjson; charset=utf-8")
		h.Set("Cache-Control", "no-store")
		h.Set("X-Accel-Buffering", "no")
		p.w.WriteHeader(http.StatusOK)
		p.began = true
	}
	if _, err := p.w.Write(line); err != nil {
		return err
	}
	if err := http.NewResponseController(p.w).Flush(); err != nil && !errors.Is(err, http.ErrNotSupported) {
		return err
	}
	return nil
}

func (p *pieces) say(x asking.Piece) error {
	out := api.AskingPiece{}
	if s := x.Source; s == nil {
		out.Text = &x.Text
	} else {
		out.Source = &struct {
			Name       string `json:"name"`
			NoteId     string `json:"noteId"`
			NotebookId string `json:"notebookId"`
			Number     int    `json:"number"`
			Paragraph  string `json:"paragraph"`
			Words      string `json:"words"`
		}{Name: s.Name, NoteId: s.NoteID, NotebookId: s.NotebookID, Number: s.Number, Paragraph: s.Link, Words: s.Words}
	}
	return p.line(out)
}

func (p *pieces) line(x api.AskingPiece) error {
	raw, err := json.Marshal(x)
	if err != nil {
		return err
	}
	return p.write(append(raw, '\n'))
}

// end is the last line, or the error itself where nothing was written yet.
func (p *pieces) end(h *handlers, r *http.Request, end asking.End, err error) {
	if err == nil {
		out := api.AskingPiece{End: &struct {
			Linked  bool `json:"linked"`
			Nothing bool `json:"nothing"`
		}{Linked: end.Linked, Nothing: end.Nothing}}
		_ = p.line(out)
	}
	p.mu.Lock()
	began := p.began
	p.mu.Unlock()
	if err != nil && began {
		message := "Something went wrong on the way. Try again."
		if e := (*apperr.Error)(nil); errors.As(err, &e) {
			message = e.Message
		} else if r.Context().Err() == nil {
			h.log.Error("answering", "err", err)
		}
		_ = p.line(api.AskingPiece{Error: &message})
	}
	p.mu.Lock()
	close(p.done)
	began = p.began
	p.mu.Unlock()
	if err != nil && !began {
		h.fail(p.w, r, err)
	}
}

func (h *handlers) AskNotes(w http.ResponseWriter, r *http.Request) {
	who := h.asks(w, r)
	var body api.AskNotesJSONRequestBody
	if who == "" || !h.decode(w, r, &body) {
		return
	}
	in, place := deref(body.NotebookId), deref(body.SubnotebookId)
	if in == "" && place != "" {
		h.fail(w, r, apperr.New(apperr.Invalid, "Say which notebook the subnotebook is in."))
		return
	}
	p := answerInPieces(w)
	end, err := h.asking.Ask(r.Context(), who, in, place, body.Question, p.say)
	p.end(h, r, end, err)
}

func (h *handlers) SummarizeNote(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, noteID api.NoteId) {
	who := h.asks(w, r)
	if who == "" {
		return
	}
	p := answerInPieces(w)
	err := h.asking.Summarize(r.Context(), who, notebookID, noteID, func(at asking.Progress) error {
		return p.line(api.AskingPiece{Reading: &struct {
			Of   int `json:"of"`
			Part int `json:"part"`
		}{Of: at.Of, Part: at.Part}})
	}, func(words string) error {
		return p.line(api.AskingPiece{Text: &words})
	})
	p.end(h, r, asking.End{}, err)
}

// HearAttachment turns a recording into text. It can take as long as the recording is, so it
// answers as a question is: the empty lines meanwhile keep the connection.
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
	p.end(h, r, asking.End{}, err)
}
