package asking

import "sync"

const (
	// atOnceEach is how many recordings one person may have sent at once, and atOnceAll
	// everyone together: the server hears one after another, on a computer that may be small.
	atOnceEach = 2
	atOnceAll  = 6
)

// turns counts what is being turned into text.
type turns struct {
	mu  sync.Mutex
	of  map[string]int
	all int
}

// take is a turn for someone, or false when they, or all together, have as many as they may.
// done gives it back.
func (t *turns) take(who string) (done func(), ok bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.of[who] >= atOnceEach || t.all >= atOnceAll {
		return nil, false
	}
	t.of[who]++
	t.all++
	return func() {
		t.mu.Lock()
		defer t.mu.Unlock()
		t.all--
		if t.of[who]--; t.of[who] == 0 {
			delete(t.of, who)
		}
	}, true
}
