// Package asking has voice notes turned into text by a server that this Preston's admin has set
// the address of (package speech).
//
// Three things decide what is sent there, each time anew: the admin set an address; whoever
// owns the notebook turned it on for that address; and the person asking sees the note. The
// last two are asked of the database (syncer/asking.go). What was said is never logged.
package asking

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/keyfile"
	"github.com/locodarwin/preston/server/internal/ratelimit"
	"github.com/locodarwin/preston/server/internal/speech"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// Config is how whoever runs the server set it up.
type Config struct {
	// Speech is the server set where Preston is started. Then it can't be changed in the app.
	Speech speech.Place
	// Files are the notes' files, for the recordings in them.
	Files Files
	// Local is the desktop app's mode, which sends nothing anywhere.
	Local bool
	// Secrets seals the keys.
	Secrets *keyfile.Key
}

// Service does it.
type Service struct {
	st   *store.Store
	sync *syncer.Service
	log  *slog.Logger
	ears *speech.Client
	cfg  Config
	// often is how often a person may ask.
	often *ratelimit.Limiter
	busy  turns
}

// New makes the service.
func New(st *store.Store, sync *syncer.Service, log *slog.Logger, cfg Config) *Service {
	return &Service{
		st: st, sync: sync, log: log, cfg: cfg, ears: speech.New(),
		often: ratelimit.New(6, 20), busy: turns{of: map[string]int{}},
	}
}

const (
	settingKey = "asking"
	speechFor  = "asking.speech"
)

// Model is the server and its model as the admin sets them. Key is a new one, or empty to keep the one there
// is, which is never given back.
type Model struct {
	Address, Model, Key string
}

// ModelState is the same as the admin is shown it.
type ModelState struct {
	Address, Model string
	KeySaved       bool
	// Problem is why its key can't be used.
	Problem string
	// Fixed says it was set where the server is started.
	Fixed bool
}

type storedModel struct {
	Address string `json:"address"`
	Model   string `json:"model"`
	Key     string `json:"key,omitempty"` // sealed
}

type stored struct {
	Speech storedModel `json:"speech"`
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
func (s *Service) open(m storedModel) (speech.Place, string) {
	p := speech.Place{Address: m.Address, Model: m.Model}
	if m.Key == "" {
		return p, ""
	}
	if s.cfg.Secrets == nil {
		return p, "This server has nothing to open the key with."
	}
	key, err := s.cfg.Secrets.Open(m.Key, speechFor)
	if err != nil {
		return p, "The key was sealed with a " + keyfile.Name + " that this Preston does not have, as when the database is restored on another server. Enter it again."
	}
	p.Key = key
	return p, ""
}

// place is the server that is set. Its Host is where what is sent goes, for people to read,
// and what they agree to.
func (s *Service) place(ctx context.Context) (speech.Place, error) {
	switch {
	case s.cfg.Local:
		return speech.Place{}, nil
	case s.cfg.Speech.Set():
		return s.cfg.Speech, nil
	}
	set, err := s.load(ctx)
	if err != nil {
		return speech.Place{}, err
	}
	p, _ := s.open(set.Speech)
	return p, nil
}

// AdminState is the settings for the admin, whose right to see them the caller checked.
func (s *Service) AdminState(ctx context.Context) (ModelState, error) {
	if f := s.cfg.Speech; f.Set() {
		return ModelState{Address: f.Address, Model: f.Model, KeySaved: f.Key != "", Fixed: true}, nil
	}
	set, err := s.load(ctx)
	if err != nil {
		return ModelState{}, err
	}
	m := set.Speech
	_, problem := s.open(m)
	return ModelState{Address: m.Address, Model: m.Model, KeySaved: m.Key != "", Problem: problem}, nil
}

func invalid(field, format string, args ...any) error {
	e := apperr.New(apperr.Invalid, format, args...).(*apperr.Error)
	e.Field = field
	return e
}

// typed is the server as an admin typed it, with the saved key where none was: that only for
// the computer it was saved for, so that a key is never sent to another.
func (s *Service) typed(ctx context.Context, m Model) (speech.Place, error) {
	if s.cfg.Local {
		return speech.Place{}, apperr.New(apperr.Unavailable, "Nothing leaves this computer, so there is no speech server here.")
	}
	if s.cfg.Speech.Set() {
		return s.cfg.Speech, nil
	}
	set, err := s.load(ctx)
	if err != nil {
		return speech.Place{}, err
	}
	was := set.Speech
	address, err := speech.CleanAddress(m.Address)
	if err != nil {
		return speech.Place{}, invalid("address", "That address can't be used: %s.", err.Error())
	}
	p := speech.Place{Address: address, Model: strings.TrimSpace(m.Model), Key: strings.TrimSpace(m.Key)}
	switch {
	case address == "":
		return speech.Place{}, nil
	case p.Model == "" || len(p.Model) > 200:
		return p, invalid("model", "Enter the name of the model, as the address knows it.")
	case strings.ContainsAny(p.Key, "\r\n") || len(p.Key) > 1000:
		return p, invalid("key", "That is not a key.")
	case p.Key == "" && was.Key != "" && sameServer(address, was.Address):
		old, problem := s.open(was)
		if problem != "" {
			return p, invalid("key", "%s", problem)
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

// Save keeps the settings. With another computer in them, everyone has to turn it on again.
func (s *Service) Save(ctx context.Context, in Model) (ModelState, error) {
	p, err := s.typed(ctx, in)
	if err != nil {
		return ModelState{}, err
	}
	var set stored
	if p.Set() && !s.cfg.Speech.Set() {
		set.Speech = storedModel{Address: p.Address, Model: p.Model}
		if p.Key != "" {
			if s.cfg.Secrets == nil {
				return ModelState{}, apperr.New(apperr.Unavailable, "This server has nothing to seal a key with.")
			}
			if set.Speech.Key, err = s.cfg.Secrets.Seal(p.Key, speechFor); err != nil {
				return ModelState{}, err
			}
		}
	}
	raw, err := json.Marshal(set)
	if err != nil {
		return ModelState{}, err
	}
	if err := s.st.SetInstanceSetting(ctx, settingKey, string(raw)); err != nil {
		return ModelState{}, err
	}
	return s.AdminState(ctx)
}

// Tried is how a try went.
type Tried struct {
	OK      bool
	Message string
}

// Try has the server typed listen to a second of silence, with nothing of anyone's notes.
func (s *Service) Try(ctx context.Context, in Model) (Tried, error) {
	p, err := s.typed(ctx, in)
	if err != nil {
		return Tried{}, err
	}
	if !p.Set() {
		return Tried{}, invalid("address", "Enter an address first.")
	}
	// A server that hears nothing in silence has answered.
	_, err = s.ears.Hear(ctx, p, quiet())
	var e *speech.Error
	switch {
	case ctx.Err() != nil:
		return Tried{}, ctx.Err()
	case err == nil:
		return Tried{OK: true, Message: "It turns speech into text."}, nil
	case errors.As(err, &e):
		return Tried{Message: e.Message}, nil
	}
	return Tried{Message: "It did not work."}, nil
}

// AsOftenAsTheyLike lifts the limits, for tests.
func (s *Service) AsOftenAsTheyLike() { s.often = ratelimit.New(1e6, 1e6) }
