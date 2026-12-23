package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/syncer"
)

const (
	// writeBudget is how much one person may write through sync and the
	// REST endpoints together: this much at once, then this much an hour.
	// A day of typing is well under a megabyte, and a whole manuscript
	// brought in a few; a page written whole a thousand times is not.
	writeBudget = 32 << 20
	// smallWrite is what may still be written while the disk is low: an
	// edit, a deletion to make room; never a document written whole.
	smallWrite = 64 << 10
	// copyBudget is how much the server may write for one person by keeping
	// drafts and restoring them, which take a short request each however long
	// the book: this much an hour, apart from what they send, so that no
	// restore keeps their typing waiting.
	copyBudget = 32 << 20
)

const lowDiskMessage = "The server is almost out of disk space, so it is taking only small changes now. Tell whoever runs it."

// lowDisk is whether the database's disk is almost full.
func (h *handlers) lowDisk() bool {
	return h.dialect == "sqlite" && h.files != nil && h.files.Room() != nil
}

// spend takes n bytes from the person's write budget and, while the
// database's disk is low, refuses more than a small write; otherwise it
// answers 429 or 503 with a Retry-After. The app keeps what it could not
// send and sends it then.
func (h *handlers) spend(w http.ResponseWriter, r *http.Request, userID string, n int) bool {
	if n > smallWrite && h.lowDisk() {
		w.Header().Set("Retry-After", "300")
		h.fail(w, r, apperr.New(apperr.Unavailable, lowDiskMessage))
		return false
	}
	ok, wait := h.writeBytes.Take(userID, float64(n))
	if !ok {
		w.Header().Set("Retry-After", strconv.Itoa(int(wait.Seconds())+1))
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too much was written in the last hour. Try again in a few minutes.")
		return false
	}
	return true
}

// putOff is a refusal of what may be asked again later.
type putOff struct {
	error
	seconds int
}

func (p *putOff) Unwrap() error { return p.error }

// copying is what a draft or a restore asks before it writes, for the person
// it writes for: spend, but for writes whose size only shows as they are made.
// One that is larger than all of copyBudget is let through once, and the next
// waits until that is made up for.
func (h *handlers) copying(userID string) syncer.Spend {
	spent := 0
	return func(n int) error {
		if n <= spent {
			return nil // made again from the start, after another write came between
		}
		if n > smallWrite && h.lowDisk() {
			return &putOff{apperr.New(apperr.Unavailable, lowDiskMessage), 300}
		}
		if ok, wait := h.copyBytes.Owe(userID, float64(n-spent)); !ok {
			return &putOff{apperr.New(apperr.TooMany, "Too much was restored or kept as drafts in the last hour. Try again later."), int(wait.Seconds()) + 1}
		}
		spent = n
		return nil
	}
}

// failLater is fail for a call that copying may have refused.
func (h *handlers) failLater(w http.ResponseWriter, r *http.Request, err error) {
	var later *putOff
	if errors.As(err, &later) {
		w.Header().Set("Retry-After", strconv.Itoa(later.seconds))
	}
	h.fail(w, r, err)
}

// opsSize is what a push asks to write, roughly as it was sent.
func opsSize(ops []syncer.Op) int {
	n := 0
	for _, op := range ops {
		n += len(op.OpID) + len(op.Entity) + len(op.ID) + len(op.HLC) + fieldsSize(op.Fields)
	}
	return n
}

func fieldsSize(fields map[string]json.RawMessage) int {
	n := 0
	for k, v := range fields {
		n += len(k) + len(v)
	}
	return n
}
