package inbound

import (
	"context"
	"time"

	"github.com/locodarwin/preston/server/internal/syncer"
)

// SetNow moves the service's clock.
func (s *Service) SetNow(now func() time.Time) { s.now = now }

// SetAttach adds files' rows through f.
func (s *Service) SetAttach(f func(context.Context, string, string, syncer.NewAttachment) (*syncer.Row, error)) {
	s.attach = f
}

// SetSilence is how long a mail server may say nothing.
func (r *Reader) SetSilence(d time.Duration) { r.silence = d }

// SetTimeout is how long one check may take.
func (r *Reader) SetTimeout(d time.Duration) { r.timeout = d }

// DeliverRaw deals with a whole message as a mailbox would hand it over.
func (r *Reader) DeliverRaw(ctx context.Context, raw []byte) (made bool, err error) {
	head := raw
	if len(head) > maxHeaderRead {
		head = head[:maxHeaderRead]
	}
	got, err := r.deliverParts(ctx, head, int64(len(raw)), false, func() ([]byte, error) { return raw, nil })
	return got.made, err
}

// Limits a test needs to reach.
const (
	MaxPerDay     = maxPerDay
	MaxFiles      = maxFiles
	MaxMessage    = maxMessage
	MaxBoundaries = maxBoundaries
	MaxRefusedDay = maxRefusedListed
)
