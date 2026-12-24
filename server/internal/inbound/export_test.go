package inbound

import "context"

// DeliverRaw deals with a whole message as a mailbox would hand it over.
func (r *Reader) DeliverRaw(ctx context.Context, raw []byte) (bool, error) {
	head := raw
	if len(head) > maxHeaderRead {
		head = head[:maxHeaderRead]
	}
	return r.deliverParts(ctx, head, int64(len(raw)), func() ([]byte, error) { return raw, nil })
}

// Limits a test needs to reach.
const (
	MaxPerDay     = maxPerDay
	MaxFiles      = maxFiles
	MaxMessage    = maxMessage
	MaxBoundaries = maxBoundaries
	MaxRefusedDay = maxRefusedListed
)
