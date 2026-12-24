// Package asking finds notes by what they mean, answers questions from them and sums them up,
// with a language model that this Preston's admin has set the address of (package llm).
//
// Three things decide what is sent there, each time anew: the admin set an address; whoever
// owns the notebook turned it on for that address; and the person asking sees the note. The
// last two are asked of the database (syncer/asking.go) as the notes are read. What notes say
// is never logged.
package asking

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/keyfile"
	"github.com/locodarwin/preston/server/internal/llm"
	"github.com/locodarwin/preston/server/internal/ratelimit"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// Config is how whoever runs the server set it up.
type Config struct {
	// Answers and Meaning are the models set where the server is started. Then they can't be
	// changed in the app.
	Answers, Meaning, Speech llm.Place
	// Files are the notes' files, for the recordings in them.
	Files Files
	// Local is the desktop app's mode, which sends nothing anywhere.
	Local bool
	// Secrets seals the keys.
	Secrets *keyfile.Key
}

// Service does it.
type Service struct {
	st    *store.Store
	sync  *syncer.Service
	log   *slog.Logger
	model *llm.Client
	cfg   Config
	// often is how often a person may ask.
	often *ratelimit.Limiter
	// looks is how often they may look for what is close in meaning, as they type.
	looks *ratelimit.Limiter
	busy  turns
	// hears is busy for recordings, which take long.
	hears turns
	// wake has the notes read now (reading.go).
	wake chan struct{}
	// rest is how long a note is left alone after a change before it is read.
	rest time.Duration

	mu sync.Mutex
	// trouble is what went wrong when notes were last read, for the admin.
	trouble string
}

// New makes the service.
func New(st *store.Store, sync *syncer.Service, log *slog.Logger, cfg Config) *Service {
	return &Service{
		st: st, sync: sync, log: log, cfg: cfg, model: llm.New(),
		often: ratelimit.New(6, 20), looks: ratelimit.New(30, 30), busy: turns{of: map[string]int{}}, hears: turns{of: map[string]int{}},
		wake: make(chan struct{}, 1), rest: noteRests,
	}
}

const (
	settingKey = "asking"
	answersFor = "asking.answers"
	meaningFor = "asking.meaning"
	speechFor  = "asking.speech"
)

// Model is a model as the admin sets it. Key is a new one, or empty to keep the one there
// is, which is never given back.
type Model struct {
	Address, Model, Key string
}

// Settings are all of them.
type Settings struct{ Answers, Meaning, Speech Model }

// ModelState is a model as the admin is shown it.
type ModelState struct {
	Address, Model string
	KeySaved       bool
	// Problem is why its key can't be used.
	Problem string
	// Fixed says it was set where the server is started.
	Fixed bool
}

// SettingsState is what the admin is shown.
type SettingsState struct {
	Answers, Meaning, Speech ModelState
	// Trouble is what went wrong when notes were last read for their meaning.
	Trouble string
	// Read is how many notes have been.
	Read int
}

type storedModel struct {
	Address string `json:"address"`
	Model   string `json:"model"`
	Key     string `json:"key,omitempty"` // sealed
}

type stored struct {
	Answers storedModel `json:"answers"`
	Meaning storedModel `json:"meaning"`
	Speech  storedModel `json:"speech"`
}

func (s *Service) load(ctx context.Context) (stored, error) {
	var out stored
	raw, ok, err := s.st.InstanceSetting(ctx, settingKey)
	if err != nil || !ok {
		return out, err
	}
	return out, json.Unmarshal([]byte(raw), &out)
}

// open is a stored model with its key, and why the key can't be had.
func (s *Service) open(m storedModel, purpose string) (llm.Place, string) {
	p := llm.Place{Address: m.Address, Model: m.Model}
	if m.Key == "" {
		return p, ""
	}
	if s.cfg.Secrets == nil {
		return p, "This server has nothing to open the key with."
	}
	key, err := s.cfg.Secrets.Open(m.Key, purpose)
	if err != nil {
		return p, "The key was sealed with a " + keyfile.Name + " that this Preston does not have, as when the database is restored on another server. Enter it again."
	}
	p.Key = key
	return p, ""
}

// Places are the models that are set. Speech is the one that turns speech into text.
type Places struct{ Answers, Meaning, Speech llm.Place }

// To is where what is sent goes, for people to read, and what they agree to: the computers'
// names. It is empty when no model is set.
func (p Places) To() string {
	var hosts []string
	for _, m := range []llm.Place{p.Answers, p.Meaning, p.Speech} {
		if h := m.Host(); m.Set() && !slices.Contains(hosts, h) {
			hosts = append(hosts, h)
		}
	}
	if n := len(hosts); n > 2 {
		return strings.Join(hosts[:n-1], ", ") + " and " + hosts[n-1]
	}
	return strings.Join(hosts, " and ")
}

func (s *Service) places(ctx context.Context) (Places, error) {
	if s.cfg.Local {
		return Places{}, nil
	}
	out := Places{Answers: s.cfg.Answers, Meaning: s.cfg.Meaning, Speech: s.cfg.Speech}
	if out.Answers.Set() && out.Meaning.Set() && out.Speech.Set() {
		return out, nil
	}
	set, err := s.load(ctx)
	if err != nil {
		return Places{}, err
	}
	if !out.Answers.Set() {
		out.Answers, _ = s.open(set.Answers, answersFor)
	}
	if !out.Meaning.Set() {
		out.Meaning, _ = s.open(set.Meaning, meaningFor)
	}
	if !out.Speech.Set() {
		out.Speech, _ = s.open(set.Speech, speechFor)
	}
	return out, nil
}

// AdminState is the settings for the admin, whose right to see them the caller checked.
func (s *Service) AdminState(ctx context.Context) (SettingsState, error) {
	set, err := s.load(ctx)
	if err != nil {
		return SettingsState{}, err
	}
	state := func(m storedModel, purpose string, fixed llm.Place) ModelState {
		if fixed.Set() {
			return ModelState{Address: fixed.Address, Model: fixed.Model, KeySaved: fixed.Key != "", Fixed: true}
		}
		_, problem := s.open(m, purpose)
		return ModelState{Address: m.Address, Model: m.Model, KeySaved: m.Key != "", Problem: problem}
	}
	out := SettingsState{Answers: state(set.Answers, answersFor, s.cfg.Answers), Meaning: state(set.Meaning, meaningFor, s.cfg.Meaning), Speech: state(set.Speech, speechFor, s.cfg.Speech)}
	s.mu.Lock()
	out.Trouble = s.trouble
	s.mu.Unlock()
	out.Read, err = s.sync.CountRead(ctx)
	return out, err
}

func invalid(field, format string, args ...any) error {
	e := apperr.New(apperr.Invalid, format, args...).(*apperr.Error)
	e.Field = field
	return e
}

// merged is a model as typed, with the saved key where none was: that only for the computer
// it was saved for, so that a key is never sent to another.
func (s *Service) merged(field string, m Model, was storedModel, purpose string, fixed llm.Place) (llm.Place, error) {
	if fixed.Set() {
		return fixed, nil
	}
	address, err := llm.CleanAddress(m.Address)
	if err != nil {
		return llm.Place{}, invalid(field, "That address can't be used: %s.", err.Error())
	}
	p := llm.Place{Address: address, Model: strings.TrimSpace(m.Model), Key: strings.TrimSpace(m.Key)}
	switch {
	case address == "":
		return llm.Place{}, nil
	case p.Model == "" || len(p.Model) > 200:
		return p, invalid(field, "Enter the name of the model, as the address knows it.")
	case strings.ContainsAny(p.Key, "\r\n") || len(p.Key) > 1000:
		return p, invalid(field, "That is not a key.")
	case p.Key == "" && was.Key != "" && sameServer(address, was.Address):
		old, problem := s.open(was, purpose)
		if problem != "" {
			return p, invalid(field, "%s", problem)
		}
		p.Key = old.Key
	}
	return p, nil
}

// sameServer is whether two addresses are of one server, reached the same way.
func sameServer(a, b string) bool {
	begin := func(s string) string {
		scheme, rest, _ := strings.Cut(s, "://")
		host, _, _ := strings.Cut(rest, "/")
		return strings.ToLower(scheme + "://" + host)
	}
	return begin(a) == begin(b)
}

// typed is the settings an admin typed, as they would be used.
func (s *Service) typed(ctx context.Context, in Settings) (Places, error) {
	if s.cfg.Local {
		return Places{}, apperr.New(apperr.Unavailable, "Nothing leaves this computer, so there is no language model here.")
	}
	was, err := s.load(ctx)
	if err != nil {
		return Places{}, err
	}
	var out Places
	if out.Answers, err = s.merged("answers", in.Answers, was.Answers, answersFor, s.cfg.Answers); err != nil {
		return Places{}, err
	}
	if out.Meaning, err = s.merged("meaning", in.Meaning, was.Meaning, meaningFor, s.cfg.Meaning); err != nil {
		return Places{}, err
	}
	out.Speech, err = s.merged("speech", in.Speech, was.Speech, speechFor, s.cfg.Speech)
	return out, err
}

// Save keeps the settings. With another computer in them, everyone has to turn it on again.
func (s *Service) Save(ctx context.Context, in Settings) (SettingsState, error) {
	p, err := s.typed(ctx, in)
	if err != nil {
		return SettingsState{}, err
	}
	seal := func(m, fixed llm.Place, purpose string) (storedModel, error) {
		if fixed.Set() || !m.Set() {
			return storedModel{}, nil
		}
		out := storedModel{Address: m.Address, Model: m.Model}
		if m.Key == "" {
			return out, nil
		}
		if s.cfg.Secrets == nil {
			return out, apperr.New(apperr.Unavailable, "This server has nothing to seal a key with.")
		}
		var err error
		out.Key, err = s.cfg.Secrets.Seal(m.Key, purpose)
		return out, err
	}
	var set stored
	if set.Answers, err = seal(p.Answers, s.cfg.Answers, answersFor); err != nil {
		return SettingsState{}, err
	}
	if set.Meaning, err = seal(p.Meaning, s.cfg.Meaning, meaningFor); err != nil {
		return SettingsState{}, err
	}
	if set.Speech, err = seal(p.Speech, s.cfg.Speech, speechFor); err != nil {
		return SettingsState{}, err
	}
	raw, err := json.Marshal(set)
	if err != nil {
		return SettingsState{}, err
	}
	if err := s.st.SetInstanceSetting(ctx, settingKey, string(raw)); err != nil {
		return SettingsState{}, err
	}
	s.setTrouble("")
	s.Wake()
	return s.AdminState(ctx)
}

// Tried is how a try of one model went.
type Tried struct {
	OK      bool
	Message string
}

// Try asks each model typed for a little, with nothing of anyone's notes. One that is not
// set has an empty Message.
func (s *Service) Try(ctx context.Context, in Settings) (answers, meaning, speech Tried, err error) {
	p, err := s.typed(ctx, in)
	if err != nil {
		return answers, meaning, speech, err
	}
	var wait sync.WaitGroup
	if p.Answers.Set() {
		wait.Go(func() {
			said := ""
			err := s.model.Chat(ctx, p.Answers, []llm.Message{{Role: "user", Content: "Answer with the one word: ready"}}, 200, func(words string) error {
				said += words
				return nil
			})
			if err == nil && strings.TrimSpace(said) == "" {
				err = &llm.Error{Message: "It answered, but said nothing. Is " + p.Answers.Model + " a model that writes?"}
			}
			answers = tried(err, "It answers.")
		})
	}
	if p.Meaning.Set() {
		wait.Go(func() {
			_, err := s.model.Embed(ctx, p.Meaning, []string{"A note about apples"})
			meaning = tried(err, "It says what a text means.")
		})
	}
	if p.Speech.Set() {
		wait.Go(func() {
			// A server that hears nothing in silence has answered.
			_, err := s.model.Hear(ctx, p.Speech, quiet())
			speech = tried(err, "It turns speech into text.")
		})
	}
	wait.Wait()
	return answers, meaning, speech, ctx.Err()
}

func tried(err error, ok string) Tried {
	var e *llm.Error
	switch {
	case err == nil:
		return Tried{OK: true, Message: ok}
	case errors.As(err, &e):
		return Tried{Message: e.Message}
	}
	return Tried{Message: "It did not work."}
}

func (s *Service) setTrouble(what string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.trouble = what
}
