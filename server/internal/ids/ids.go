// Package ids makes the IDs Preston works out rather than draws: the same
// inputs make the same ID on every device and on the server, so two
// devices that make the same row offline make one row.
package ids

import (
	"crypto/sha256"
	"fmt"

	"github.com/google/uuid"
)

// HashID is a UUID-shaped (version 8, RFC 9562) SHA-256 of a string.
func HashID(s string) string {
	sum := sha256.Sum256([]byte(s))
	b := sum[:16]
	b[6] = b[6]&0x0f | 0x80
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

// Pair is the ID of a row that stands for a pair (a file a note
// links to): a hash of the two IDs in order, so nobody can choose two of
// their own that make another's.
func Pair(a, b string) string {
	if a == "" || b == "" {
		return ""
	}
	return HashID(a + "/" + b)
}

// IsHashed says whether an ID has the shape of HashID's: a version 8 UUID
// written the usual way (lowercase, with dashes). Devices and scripts draw
// theirs of versions 1 to 7, which no ID Preston works out can equal.
func IsHashed(id string) bool {
	u, err := uuid.Parse(id)
	return err == nil && u.String() == id && u.Variant() == uuid.RFC4122 && u.Version() == 8
}
