package asking

import "time"

// noteRests is how long nobody has changed a note when it is read.
const noteRests = 2 * time.Minute

// Wake has the notes that changed read now.
func (s *Service) Wake() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}
