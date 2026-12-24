package syncer

import (
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// An HLC (hybrid logical clock) is written as a string that sorts in time
// order: milliseconds since the epoch (13 digits), a counter (4 hex
// digits) for events in the same millisecond, and the ID of the device
// that made it, which breaks ties between devices. Comparing two HLCs is
// comparing the strings. The client side lives in web/src/lib/sync/hlc.ts;
// shared/sync-vectors.json keeps the two in agreement.
var hlcPattern = regexp.MustCompile(`^(\d{13})-([0-9a-f]{4})-([A-Za-z0-9_-]{1,32})$`)

// maxClockSkew is how far ahead of the server's clock an HLC may be. A
// device with its clock set to next year would otherwise win every
// conflict until next year.
const maxClockSkew = time.Minute

// checkHLC validates an HLC's format and that it is not from the future.
func checkHLC(h string, now time.Time) error {
	m := hlcPattern.FindStringSubmatch(h)
	if m == nil {
		return fmt.Errorf("%q is not a valid HLC", h)
	}
	ms, _ := strconv.ParseInt(m[1], 10, 64)
	if time.UnixMilli(ms).After(now.Add(maxClockSkew)) {
		return errors.New("This device's clock is ahead of the server's. Set it to the right time.") //nolint:staticcheck // the app shows it
	}
	return nil
}

// hlcTime is when an HLC was made, or the zero time for none.
func hlcTime(h string) time.Time {
	if len(h) < 13 {
		return time.Time{}
	}
	ms, err := strconv.ParseInt(h[:13], 10, 64)
	if err != nil {
		return time.Time{}
	}
	return time.UnixMilli(ms).UTC()
}

// A field may hold a clock from the future: it was written while the server's own clock
// was ahead, which has been put right since. No edit made now is newer than that, so all
// that people write there would be dropped until that time comes. Such an edit is taken,
// under a clock just after the one held, so that every device takes it too. Its node ends
// in when the edit was really made, and the next edits are held against that.

// heldAhead is how far ahead of the server a held clock is from the future. The app sends
// an edit just after what it replaces up to 55 seconds ahead, and dated now beyond that.
const heldAhead = 45 * time.Second

// madePattern finds when an edit was made at the end of a clock that is just after
// another: "-at" and its milliseconds in base 36.
var madePattern = regexp.MustCompile(`-at([0-9a-z]{8})$`)

// madeAt is when the edit was made that a clock like that is of.
func madeAt(clock string) (time.Time, bool) {
	m := madePattern.FindStringSubmatch(clock)
	if m == nil {
		return time.Time{}, false
	}
	ms, err := strconv.ParseInt(m[1], 36, 64)
	return time.UnixMilli(ms), err == nil
}

// startClock is the clock of how a row starts that two devices may both make: older than
// any edit's, so that what anyone wrote in it stands. The app has the same (hlc.ts).
func startClock(hlc string) string { return neverClock + hlc[len(neverClock):] }

const neverClock = "0000000000000-0000"

// isNewer says whether an op of hlc is newer than what a field holds.
func isNewer(hlc, clock string, now time.Time) bool {
	if hlc > clock {
		return true
	}
	if strings.HasPrefix(hlc, neverClock) {
		return false
	}
	// When it was made may be from the future too: the server's clock was wrong twice.
	if made, ok := madeAt(clock); ok && !made.After(now.Add(heldAhead)) {
		return !hlcTime(hlc).Before(made)
	}
	return isAhead(clock, now)
}

func isAhead(clock string, now time.Time) bool {
	return hlcTime(clock).After(now.Add(heldAhead))
}

// overAhead is the clock for the fields an op of hlc sets on a row: its own, or one
// just after the newest from the future that it replaces.
func overAhead(op Op, clocks map[string]string, now time.Time) string {
	held := ""
	for name := range op.Fields {
		if clock := clocks[name]; clock > held && isNewer(op.HLC, clock, now) {
			held = clock
		}
	}
	if _, ok := madeAt(held); !ok && !isAhead(held, now) || op.HLC > held && !isAhead(op.HLC, now) {
		return op.HLC
	}
	return afterMade(held, op.HLC, now)
}

// afterMade is a clock just after another, of an edit made at hlc, or now if that is
// from the future itself.
func afterMade(clock, hlc string, now time.Time) string {
	made := hlcTime(hlc)
	if isAhead(hlc, now) {
		made = now
	}
	next := clockAfter(hlc, clock)
	return madeOn(next[:19]+hlcPattern.FindStringSubmatch(hlc)[3], made.UnixMilli())
}

// madeOn is a clock that says of its edit when it was made.
func madeOn(clock string, ms int64) string {
	node := madePattern.ReplaceAllString(clock[19:], "")
	return fmt.Sprintf("%s%s-at%08s", clock[:19], node[:min(len(node), 21)], strconv.FormatInt(ms, 36))
}
