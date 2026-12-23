package syncer

import (
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"
)

// history is versions a gap apart, the newest first and now, each of size
// bytes; the id says how long ago each was.
func history(now time.Time, span, gap time.Duration, size int64) []stored {
	var out []stored
	for ago := time.Duration(0); ago < span; ago += gap {
		out = append(out, stored{id: ago.String(), size: size, at: now.Add(-ago)})
	}
	return out
}

func without(vs []stored, gone []string) []stored {
	return slices.DeleteFunc(slices.Clone(vs), func(v stored) bool { return slices.Contains(gone, v.id) })
}

// A history keeps everything of the last two days, then the last and the
// longest of each hour, then of each day.
func TestAHistoryThinsWithAge(t *testing.T) {
	now := time.Date(2026, 6, 15, 12, 30, 0, 0, time.UTC)
	// Someone who writes from nine to five every day.
	vs := slices.DeleteFunc(history(now, 100*24*time.Hour, 20*time.Minute, 10), func(v stored) bool { return v.at.Hour() < 9 || v.at.Hour() >= 17 })
	// Longer versions than the last of their hour or day, one of each.
	for i, v := range vs {
		if v.at.Equal(now.Add(-72*time.Hour).Add(-20*time.Minute)) || v.at.Equal(time.Date(2026, 4, 1, 9, 10, 0, 0, time.UTC)) {
			vs[i].size = 1_000
		}
	}
	left := without(vs, thin(vs, now))
	recent, old, long := 0, map[string]int{}, 0
	wrote := 0
	for _, v := range vs {
		if now.Sub(v.at) <= keepAll {
			wrote++
		}
	}
	for _, v := range left {
		if v.size == 1_000 {
			long++
			continue
		}
		switch age := now.Sub(v.at); {
		case age <= keepAll:
			recent++
		case age <= keepHours:
			old[v.at.Format("2006-01-02 15h")]++
		default:
			old[v.at.Format("2006-01-02")]++
		}
	}
	if recent != wrote {
		t.Errorf("%d versions of the last two days are left, want all %d", recent, wrote)
	}
	if long != 2 {
		t.Errorf("%d of the two longest are left", long)
	}
	for at, n := range old {
		if n != 1 {
			t.Errorf("%d versions of %s are left, want the last", n, at)
		}
	}
	// 28 days of hours, eight to a day, and the 70 days before them.
	if n := len(old); n < 28*8+69 || n > 28*8+72 {
		t.Errorf("%d hours and days have a version", n)
	}
	if again := thin(left, now); len(again) != 0 {
		t.Errorf("thinning again takes %d more", len(again))
	}
}

// Past the bounds the least worth keeping go first, the oldest of them
// before the rest, and the last version of a day never goes.
func TestAHistoryPastItsBoundsKeepsEveryDay(t *testing.T) {
	now := time.Date(2026, 6, 15, 20, 0, 0, 0, time.UTC)
	// A version a second for a quarter of an hour, on top of a hundred days.
	days := history(now.Add(-24*time.Hour), 100*24*time.Hour, 24*time.Hour, 1_000)
	for i := range days {
		days[i].id = "day " + days[i].id
	}
	burst := history(now, 15*time.Minute, time.Second, 1_000)
	left := without(slices.Concat(burst, days), thin(slices.Concat(burst, days), now))
	if len(left) != maxVersions {
		t.Fatalf("%d versions are left, want %d", len(left), maxVersions)
	}
	if n := len(left) - 100; !slices.Equal(left[:n-1], burst[:n-1]) || !slices.Equal(left[n:], days) {
		t.Error("the burst's newest and every day are not what is left")
	}

	was := maxHistory
	defer func() { maxHistory = was }()
	maxHistory = 50_000
	left = without(slices.Concat(burst, days), thin(slices.Concat(burst, days), now))
	if len(left) != 101 || left[0] != burst[0] || !slices.Equal(left[1:], days) {
		t.Errorf("with room for fifty versions %d are left, want the last of every day", len(left))
	}
}

// A sharp cut is text taken out, not text typed, moved or put right.
func TestWhatIsASharpCut(t *testing.T) {
	var scene, other, japanese strings.Builder
	for i := range 300 {
		fmt.Fprintf(&scene, "Sentence %d of the scene says something new. ", i)
		fmt.Fprintf(&other, "%d other words altogether. ", 1000+i)
		japanese.WriteRune(rune('一' + i))
	}
	s, half := scene.String(), scene.Len()/2
	for _, c := range []struct {
		what, was, now string
		want           bool
	}{
		{"everything, for a key", s, "x", true},
		{"everything, for nothing", s, "", true},
		{"everything, for as much of something else", s, other.String(), true},
		{"a thousand characters of many", strings.Repeat(s, 5) + strings.Repeat("Goodbye. ", 150), strings.Repeat(s, 5), true},
		{"a short text", "A note of some sixty characters, which is not much to lose.", "x", true},
		{"Japanese", japanese.String(), "x", true},
		{"typing at the end", s, s + "And more.", false},
		{"typing in the middle", s, s[:half] + "and more" + s[half:], false},
		{"typing at both ends", s, "First. " + s + "Last.", false},
		{"typing in Japanese, at both ends", japanese.String(), "春" + japanese.String() + "秋", false},
		{"a sentence", s, s[45:], false},
		{"the halves swapped", s, s[half:] + s[:half], false},
		{"a word of few", "Two words.", "Two.", false},
		{"nothing", s, s, false},
		{"from nothing", "", s, false},
	} {
		if got := isCut(c.was, c.now); got != c.want {
			t.Errorf("%s: a cut %v, want %v", c.what, got, c.want)
		}
	}
	// Texts are taken apart between characters, not in one.
	for _, pair := range [][2]string{{"aéb", "aèb"}, {"é", "è"}, {"春", "春"}, {"日春", "日春日"}} {
		if a, b := differing(pair[0], pair[1]); !strings.Contains(pair[0], a) || strings.ToValidUTF8(a, "?") != a || strings.ToValidUTF8(b, "?") != b {
			t.Errorf("%q and %q differ in %q and %q", pair[0], pair[1], a, b)
		}
	}
}
