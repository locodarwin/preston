package linkimage

import (
	"context"
	"io"
	"mime"
	"strings"
	"unicode"

	"golang.org/x/net/html"
	"golang.org/x/net/html/charset"
)

const (
	// maxPage is how much of a page is read for its title.
	maxPage = 1 << 20
	// maxTitle is the longest title given, in letters.
	maxTitle = 200
)

// noTitle is the one answer for a page whose title could not be read, for
// whatever reason, the address being refused among them.
var noTitle = fail("no_title", "Preston couldn't read a title at that address.")

// Title is the title of the web page at raw, as one line of plain text. The
// page is asked for with nothing but its address: no cookies, and nothing of
// who asks or where the link is.
func (f *Fetcher) Title(ctx context.Context, raw string) (string, error) {
	res, cancel, err := f.open(ctx, raw, "text/html,application/xhtml+xml", "Preston (link title)")
	if err != nil {
		return "", noTitle
	}
	defer cancel()
	defer func() { _ = res.Body.Close() }()
	kind := res.Header.Get("Content-Type")
	switch t, _, _ := mime.ParseMediaType(kind); t {
	case "text/html", "application/xhtml+xml":
	default:
		return "", noTitle
	}
	page, err := charset.NewReader(io.LimitReader(res.Body, maxPage), kind)
	if err != nil {
		return "", noTitle
	}
	if title := titleIn(page); title != "" {
		return title, nil
	}
	return "", noTitle
}

// titleIn reads a page as far as its title. A drawing in the page can have
// titles too, which are not the page's.
func titleIn(page io.Reader) string {
	z := html.NewTokenizer(page)
	z.SetMaxBuf(maxPage)
	for {
		switch z.Next() {
		case html.ErrorToken:
			return ""
		case html.StartTagToken:
			switch name, _ := z.TagName(); string(name) {
			case "svg", "body":
				return ""
			case "title":
				if z.Next() != html.TextToken {
					return ""
				}
				return oneLine(z.Token().Data)
			}
		}
	}
}

// oneLine is a title with its line breaks and runs of spaces as one space,
// and nothing in it that does not show or that turns the text around it.
func oneLine(s string) string {
	s = strings.Map(func(r rune) rune {
		switch {
		case unicode.IsSpace(r):
			return ' '
		case r == unicode.ReplacementChar, unicode.IsControl(r), unicode.Is(unicode.Bidi_Control, r):
			return -1
		}
		return r
	}, s)
	s = strings.Join(strings.Fields(s), " ")
	if letters := []rune(s); len(letters) > maxTitle {
		s = strings.TrimSpace(string(letters[:maxTitle-1])) + "\u2026"
	}
	return s
}
