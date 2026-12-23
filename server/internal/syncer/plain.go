package syncer

import (
	"regexp"
	"strings"
	"time"

	"github.com/locodarwin/preston/server/internal/apperr"
)

// inside finds a message made for whoever writes a script: it names a field, an
// ID or a format. Others begin with a capital letter, or with someone's name and have a
// code.
var inside = regexp.MustCompile(`^[^A-Z]|_|\bID\b|\bHLC\b`)

// ForApp gives a result as the app gets it. The app shows a refusal's message to the
// person, who made a change and knows nothing of fields and IDs, so one that names those
// says the same in plain words. It reports the message it had, for the log.
func (r Result) ForApp() (out Result, was string) {
	if r.Status != "rejected" || r.Code == LockedCode || r.Code == CheckedOutCode || !inside.MatchString(r.Message) {
		return r, ""
	}
	was = r.Message
	switch {
	case strings.Contains(was, "at most"):
		r.Message = "It is too long, or there is too much of it."
	case r.Code == NotAllowedCode:
		r.Message = "Something it belongs to is gone, or is no longer shared with you."
	default:
		r.Message = "The server could not read it. Reload Preston to be sure that you have its newest version."
	}
	return r, was
}

// ClockAheadCode says that a push was refused whole because its device's clock is
// ahead. The app then sets the edits' clocks right by the server's time and sends them again.
const ClockAheadCode = "clock_ahead"

// CheckClocks refuses a push with an op from the future whole. Refused one by one, all
// that someone wrote on a device with a wrong clock would be lost to its place.
func CheckClocks(ops []Op, now time.Time) error {
	for _, op := range ops {
		if hlcTime(op.HLC).After(now.Add(maxClockSkew)) {
			return &apperr.Error{Kind: apperr.Conflict, Code: ClockAheadCode,
				Message: "This device's clock is ahead of the server's. Set it to the right time."}
		}
	}
	return nil
}
