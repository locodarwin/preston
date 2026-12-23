package notify

import (
	"context"
	"encoding/json"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/store"
)

// Kind is what a notification is about.
type Kind string

const (
	Mention Kind = "mention"
	// NoteComment: someone wrote in a thread on a note that the person is
	// already in.
	NoteComment    Kind = "note_comment"
	InviteAccepted Kind = "invite_accepted"
	// SubnotebookOwner is a subnotebook going to someone else, told to whose it was and
	// whose it is. It is not asked about in the preferences.
	SubnotebookOwner Kind = "subnotebook_owner"
	// FileCheckout tells someone about their check-out of a file: an owner
	// or admin released it, or they have had it for days (checkout.go). It
	// goes to the app's list alone, so it is not in Kinds: there is nothing
	// to choose.
	FileCheckout Kind = "file_checkout"
)

// Kinds lists the kinds people choose channels for, in the order settings
// show them. A new kind needs a line here and one in Defaults.
var Kinds = []Kind{Mention, NoteComment, InviteAccepted}

// Channels says where one kind of notification goes.
type Channels struct {
	App   bool `json:"app"`
	Email bool `json:"email"`
}

// How much a notebook may tell someone, their choice for each notebook
// they are in. Everything is the absence of a choice.
const (
	// NotebookEverything: as their choices for each kind say.
	NotebookEverything = "everything"
	// NotebookApp: in the app's list only, never by email.
	NotebookApp = "app"
	// NotebookOff: nothing at all.
	NotebookOff = "off"
)

// Prefs are a user's notification preferences, stored in their settings
// under "notifications".
type Prefs struct {
	Kinds map[Kind]Channels `json:"kinds"`
	// Notebooks holds the notebooks set to NotebookApp or NotebookOff,
	// by ID. Given to SavePrefs as nil, they stay as they were.
	Notebooks map[string]string `json:"notebooks"`
}

// Level is how much a notebook may tell the person: NotebookEverything,
// NotebookApp or NotebookOff.
func (p Prefs) Level(notebookID string) string {
	if l, ok := p.Notebooks[notebookID]; ok {
		return l
	}
	return NotebookEverything
}

// Channels is where a notification of a kind from a notebook goes: the
// kind's channels, narrowed by the notebook's level. In the app only, what
// would have reached the person by email lands in the list instead.
func (p Prefs) Channels(notebookID string, k Kind) Channels {
	c := p.Kinds[k]
	switch p.Level(notebookID) {
	case NotebookApp:
		return Channels{App: c.App || c.Email}
	case NotebookOff:
		return Channels{}
	}
	return c
}

// Outside reports whether the notebook's level lets a notification go by email
// at all. Each email checks it again as it goes, since the level may have
// changed after the notification was made.
func (p Prefs) Outside(notebookID string) bool {
	return p.Level(notebookID) == NotebookEverything
}

// alwaysInApp kinds cannot leave the in-app list, which is their record.
var alwaysInApp = map[Kind]bool{Mention: true}

// AlwaysInApp reports whether a kind always shows in the app.
func AlwaysInApp(k Kind) bool { return alwaysInApp[k] }

// Defaults are the preferences of someone who never changed them.
func Defaults() Prefs {
	return Prefs{
		Kinds: map[Kind]Channels{
			Mention:        {App: true, Email: true},
			NoteComment:    {App: true},
			InviteAccepted: {App: true, Email: true},
		},
		Notebooks: map[string]string{},
	}
}

// PrefsOf reads a user's preferences: the defaults, with whatever they
// stored on top.
func PrefsOf(u store.User) Prefs {
	p := Defaults()
	raw, ok := accounts.SettingsOf(u)["notifications"]
	if !ok {
		return p
	}
	var stored Prefs
	if err := json.Unmarshal(raw, &stored); err != nil {
		return p
	}
	for _, k := range Kinds {
		if c, ok := stored.Kinds[k]; ok {
			p.Kinds[k] = c
		}
	}
	for id, level := range stored.Notebooks {
		if quieter(level) {
			p.Notebooks[id] = level
		}
	}
	return p.normalized()
}

func (p Prefs) normalized() Prefs {
	for k := range alwaysInApp {
		c := p.Kinds[k]
		c.App = true
		p.Kinds[k] = c
	}
	return p
}

// Prefs returns a user's notification preferences.
func (s *Service) Prefs(ctx context.Context, userID string) (Prefs, store.User, error) {
	u, err := s.st.GetUser(ctx, userID)
	if err != nil {
		return Prefs{}, u, err
	}
	return PrefsOf(u), u, nil
}

// SavePrefs replaces a user's preferences. Kinds left out keep their
// current channels; mentions always stay in the app. Notebooks, when given, replace the choices for notebooks,
// keeping only those the user is in; nil leaves them as they were.
func (s *Service) SavePrefs(ctx context.Context, userID string, p Prefs) (Prefs, store.User, error) {
	for k := range p.Kinds {
		if !known(k) {
			return Prefs{}, store.User{}, apperr.New(apperr.Invalid, "%q is not a kind of notification.", k)
		}
	}
	var notebooks map[string]string
	if p.Notebooks != nil {
		for _, level := range p.Notebooks {
			if !quieter(level) {
				return Prefs{}, store.User{}, apperr.New(apperr.Invalid, "%q is not a choice for a notebook's notifications.", level)
			}
		}
		in, err := s.st.ListNotebooksForUser(ctx, userID)
		if err != nil {
			return Prefs{}, store.User{}, err
		}
		notebooks = map[string]string{}
		for _, ws := range in {
			if level, ok := p.Notebooks[ws.ID]; ok {
				notebooks[ws.ID] = level
			}
		}
	}
	var saved Prefs
	u, err := accounts.UpdateSettings(ctx, s.st, userID, func(set accounts.Settings) error {
		current := PrefsOf(store.User{Settings: mustJSON(set)})
		for k, c := range p.Kinds {
			current.Kinds[k] = c
		}
		if notebooks != nil {
			current.Notebooks = notebooks
		}
		saved = current.normalized()
		raw, err := json.Marshal(saved)
		set["notifications"] = raw
		return err
	})
	return saved, u, err
}

// quieter reports whether a level is one stored for a notebook: anything
// but Everything, which is the absence of a choice.
func quieter(level string) bool { return level == NotebookApp || level == NotebookOff }

func known(k Kind) bool {
	for _, x := range Kinds {
		if x == k {
			return true
		}
	}
	return false
}

func mustJSON(v any) string {
	raw, _ := json.Marshal(v)
	return string(raw)
}
