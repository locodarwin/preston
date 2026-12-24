package asking

import (
	"math"
	"strings"
	"testing"

	"github.com/locodarwin/preston/server/internal/find"
	"github.com/locodarwin/preston/server/internal/syncer"
)

func TestANoteIsCutAtHeadingsAndParagraphs(t *testing.T) {
	long := strings.Repeat("Words that say something about the shed. ", 12) // 492 characters
	body := "Before any heading.\n\n# The **roof**\n\n" + long + "\n\n" + long + "\n\n## Gutters\n\n- They leak\n\n```\n# no heading\n```\n"
	all := cut(syncer.AskedNote{Name: "Shed", Body: body, Fields: []find.Field{
		{Name: "Price", Kind: "number", Value: "300"}, {Name: "See", Kind: "link", Value: "0190"},
	}})
	if len(all) != 4 {
		for _, p := range all {
			t.Logf("%d: %.80q", p.Place, p.Text())
		}
		t.Fatalf("%d passages", len(all))
	}
	if w := all[0].Words(); !strings.HasPrefix(w, "Before any heading.\nThe roof\nWords") {
		t.Errorf("the first says %.60q", w)
	}
	if all[1].Under != "The roof" || !strings.HasPrefix(all[1].Text(), "Shed\nThe roof\nWords") {
		t.Errorf("the second says %.60q", all[1].Text())
	}
	if w := all[2].Words(); w != "Gutters\nThey leak\n# no heading" {
		t.Errorf("the third says %q", w)
	}
	if w := all[3].Words(); w != "Price: 300" || all[3].Paragraphs[0].Link != "" {
		t.Errorf("the fields say %q", w)
	}
	if only := cut(syncer.AskedNote{Name: "Milk"}); len(only) != 1 || only[0].Text() != "Milk" {
		t.Errorf("a name alone: %+v", only)
	}
	if none := cut(syncer.AskedNote{}); none != nil {
		t.Errorf("nothing at all: %+v", none)
	}
}

func TestALongParagraphIsCutAfterASentence(t *testing.T) {
	text := strings.Repeat("Ein Satz über Größe. ", 150)
	all := cut(syncer.AskedNote{Name: "n", Body: text})
	joined := ""
	for _, p := range all {
		for _, x := range p.Paragraphs {
			if n := len([]rune(x.Text)); n > passageLen*3/2 || !strings.HasSuffix(x.Text, ".") {
				t.Errorf("a piece of %d characters: …%q", n, x.Text[len(x.Text)-10:])
			}
			if x.Link != all[0].Paragraphs[0].Link {
				t.Error("a piece doesn't lead to the paragraph")
			}
			joined += x.Text + " "
		}
	}
	if len(all) < 3 || strings.TrimSpace(joined) != strings.TrimSpace(text) {
		t.Errorf("%d passages, and not all of it", len(all))
	}
	if n := len(cut(syncer.AskedNote{Name: "n", Body: strings.Repeat("a line\n\n", 200_000)})); n > mostPassages {
		t.Errorf("%d passages", n)
	}
}

// The same numbers as numberOf in web/src/lib/docs/headingFolds.ts gives.
func TestAParagraphHasTheAppsNumber(t *testing.T) {
	for words, want := range map[string]string{"The tern": "id1muz", "Größe 🐦 ok": "1bhrja9", "": "ztntfp"} {
		if got := numberOf(words); got != want {
			t.Errorf("numberOf(%q) = %s, want %s", words, got, want)
		}
	}
}

func TestAPackedVectorIsAsNearAsItWas(t *testing.T) {
	a, b := []float32{0.3, -0.5, 0.01, 0.8}, []float32{0.1, -0.6, 0.2, 0.7}
	var dot, aa, bb float64
	for i := range a {
		dot, aa, bb = dot+float64(a[i]*b[i]), aa+float64(a[i]*a[i]), bb+float64(b[i]*b[i])
	}
	if got, want := near(unit(a), pack(b)), dot/math.Sqrt(aa*bb); math.Abs(got-want) > 0.01 {
		t.Errorf("near = %v, want %v", got, want)
	}
	if near(unit(a), pack([]float32{1, 2})) != 0 || near(unit(a), make([]byte, 4)) != 0 {
		t.Error("near one that can't be compared")
	}
}

func TestTheParagraphThatIsMeantIsFound(t *testing.T) {
	p := cut(syncer.AskedNote{Name: "Shed", Body: "# Leaks\n\nThe paint is blue.\n\nWater leaks through the roof by the door.\n"})[0]
	if at := p.about("Where does the roof leak?"); p.Paragraphs[max(at, 0)].Text != "Water leaks through the roof by the door." {
		t.Errorf("paragraph %d", at)
	}
}
