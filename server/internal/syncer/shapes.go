package syncer

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/pagetemplates"
)

// The shapes of the kJSON fields. A value the app cannot read would break
// the page for everyone who opens it, so a write is refused unless each
// part the app reads has its JSON type. Keys the app does not know are
// left alone, for a newer app. Values arrive decoded with UseNumber.

// themeShape: a library theme's body is a theme document that passes
// every check a person's own theme does (accounts.ValidateTheme), so the
// app reads both the same way.
func themeShape(v any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return errors.New("must be a theme document")
	}
	if _, err := accounts.ValidateTheme(raw); err != nil {
		why, _ := strings.CutPrefix(err.Error(), "This theme cannot be saved: ")
		return fmt.Errorf("is not a theme Preston can use: %s", why)
	}
	return nil
}

// shapeKinds are what a drawing's shapes may be (web/src/lib/drawing.ts).
var shapeKinds = []string{"rect", "ellipse", "diamond", "cylinder", "text", "sticky", "arrow", "line", "pen", "image"}

// maxCoordinate bounds where a shape may be in its drawing, either way.
const maxCoordinate = 1_000_000

// coordinate: a finite JSON number within maxCoordinate of the origin.
func coordinate(v any) bool {
	n, ok := v.(json.Number)
	if !ok {
		return false
	}
	f, err := n.Float64()
	return err == nil && !math.IsNaN(f) && !math.IsInf(f, 0) && math.Abs(f) <= maxCoordinate
}

var boxSchema = []string{"type: object", "required: [x, y, w, h]", "properties:",
	"  x: { type: number }", "  y: { type: number }", "  w: { type: number, minimum: 0 }", "  h: { type: number, minimum: 0 }"}

// boxShape: a shape's box is {x, y, w, h}, numbers, its size not negative.
func boxShape(v any) error {
	box, ok := v.(map[string]any)
	if !ok {
		return errors.New(`must be an object, such as {"x":0,"y":0,"w":160,"h":80}`)
	}
	for _, k := range []string{"x", "y", "w", "h"} {
		if !coordinate(box[k]) {
			return fmt.Errorf("%s must be a number within %d of 0", k, maxCoordinate)
		}
	}
	for _, k := range []string{"w", "h"} {
		if f, _ := box[k].(json.Number).Float64(); f < 0 {
			return fmt.Errorf("%s must not be negative", k)
		}
	}
	return nil
}

// maxPoints bounds a pen stroke's points.
const maxPoints = 5_000

var pointsSchema = []string{"type: array", "maxItems: 5000", "items:", "  type: array", "  minItems: 2", "  maxItems: 2", "  items: { type: number }"}

// pointsShape: a list of at most maxPoints [x, y] pairs of numbers.
func pointsShape(v any) error {
	list, ok := v.([]any)
	if !ok {
		return errors.New("must be a list of [x, y] points")
	}
	if len(list) > maxPoints {
		return fmt.Errorf("holds %d points at most", maxPoints)
	}
	for i, p := range list {
		pair, ok := p.([]any)
		if !ok || len(pair) != 2 || !coordinate(pair[0]) || !coordinate(pair[1]) {
			return fmt.Errorf("point %d must be [x, y], two numbers", i+1)
		}
	}
	return nil
}

// drawingStyleChoices are the parts of a shape's style that take one of a
// few words; the colors are names the app reads, any string to it.
var drawingStyleChoices = map[string][]string{
	"size":     {"s", "m", "l"},
	"route":    {"straight", "elbow", "curved"},
	"start":    {"none", "arrow"},
	"end":      {"none", "arrow"},
	"dash":     {"solid", "dashed", "dotted"},
	"fromSide": {"top", "right", "bottom", "left"},
	"toSide":   {"top", "right", "bottom", "left"},
}

var drawingStyleSchema = []string{"type: object", "properties:",
	"  fill: { type: string }", "  stroke: { type: string }",
	"  rounded: { type: boolean }", "  bold: { type: boolean }", "  italic: { type: boolean }",
	"  size: { type: string, enum: [s, m, l] }", "  route: { type: string, enum: [straight, elbow, curved] }",
	"  start: { type: string, enum: [none, arrow] }", "  end: { type: string, enum: [none, arrow] }",
	"  dash: { type: string, enum: [solid, dashed, dotted] }",
	"  fromSide: { type: string, enum: [top, right, bottom, left] }", "  toSide: { type: string, enum: [top, right, bottom, left] }"}

// drawingStyleShape: an object whose known parts have their types; the
// rest is left for a newer app.
func drawingStyleShape(v any) error {
	style, ok := v.(map[string]any)
	if !ok {
		return errors.New("must be an object")
	}
	for name, part := range style {
		switch name {
		case "fill", "stroke":
			if s, ok := part.(string); !ok || len(s) > 40 {
				return fmt.Errorf("%s must be a color's name", name)
			}
		case "rounded", "bold", "italic":
			if _, ok := part.(bool); !ok {
				return fmt.Errorf("%s must be true or false", name)
			}
		default:
			if choices, known := drawingStyleChoices[name]; known {
				if s, ok := part.(string); !ok || !slices.Contains(choices, s) {
					return fmt.Errorf("%s must be one of %s", name, strings.Join(choices, ", "))
				}
			}
		}
	}
	return nil
}

// maxAliases bounds a page's other names, and maxAlias the characters of one.
const (
	maxAliases = 50
	maxAlias   = 200
)

var aliasesSchema = []string{"type: array", "maxItems: 50", "items: { type: string, minLength: 1, maxLength: 200 }"}

// aliasesShape: a list of names, each one line.
func aliasesShape(v any) error {
	list, ok := v.([]any)
	if !ok {
		return errors.New("must be a list of names")
	}
	if len(list) > maxAliases {
		return fmt.Errorf("holds %d names at most", maxAliases)
	}
	for i, item := range list {
		if err := nameShape(item, maxAlias); err != nil {
			return fmt.Errorf("name %d %w", i+1, err)
		}
	}
	return nil
}

// nameShape: some words on one line, as a kString field holds them.
func nameShape(v any, longest int) error {
	s, ok := v.(string)
	switch {
	case !ok:
		return errors.New("must be a string")
	case s == "":
		return errors.New("must not be empty")
	case s != trimmed(s):
		return errors.New("must not start or end with spaces")
	case utf8.RuneCountInString(s) > longest:
		return fmt.Errorf("must be at most %d characters", longest)
	}
	return oneLine(s)
}

// oneLine refuses control characters, line breaks among them.
func oneLine(s string) error {
	if strings.ContainsFunc(s, unicode.IsControl) {
		return errors.New("must be one line, with no control characters")
	}
	return nil
}

// maxTemplateFields bounds a template's fields, and maxChoices what one of
// them offers.
const (
	maxTemplateFields = 100
	maxChoices        = 100
)

var templateFieldsSchema = []string{"type: array", "maxItems: 100", "items:", "  type: object", "  required: [id, name, kind]", "  properties:",
	"    id: { type: string, maxLength: 64, description: \"The field's own ID, which the pages' values name in field_id: drawn when it is added, and never used for another.\" }",
	"    name: { type: string, minLength: 1, maxLength: 200 }",
	"    kind: { type: string, enum: [short_text, long_text, number, date, choice, link, picture], description: \"What it holds: one line, any text, a number, a date in the story as words, one of its choices, a page, or one of the page's own pictures. It never changes for an id.\" }",
	"    choices: { type: array, maxItems: 100, items: { type: string, minLength: 1, maxLength: 200 }, description: \"What a choice offers, in order.\" }"}

// templateFieldsShape: a list of {id, name, kind, choices}, each with an ID
// of its own.
func templateFieldsShape(v any) error {
	list, ok := v.([]any)
	if !ok {
		return errors.New("must be a list of fields")
	}
	if len(list) > maxTemplateFields {
		return fmt.Errorf("holds %d fields at most", maxTemplateFields)
	}
	seen := map[string]bool{}
	for i, item := range list {
		f, ok := item.(map[string]any)
		if !ok {
			return fmt.Errorf(`field %d must be an object, such as {"id":"home","name":"Home","kind":"link"}`, i+1)
		}
		id, _ := f["id"].(string)
		if !idPattern.MatchString(id) {
			return fmt.Errorf("field %d must have an id of letters, digits and dashes", i+1)
		}
		if seen[id] {
			return fmt.Errorf("two fields have the id %q", id)
		}
		seen[id] = true
		if err := nameShape(f["name"], maxAlias); err != nil {
			return fmt.Errorf("the name of field %d %w", i+1, err)
		}
		kind, _ := f["kind"].(string)
		if !slices.Contains(fieldKinds, kind) {
			return fmt.Errorf("the kind of field %d must be one of %s", i+1, strings.Join(fieldKinds, ", "))
		}
		choices, given := f["choices"]
		if !given {
			continue
		}
		options, ok := choices.([]any)
		if !ok || len(options) > maxChoices {
			return fmt.Errorf("the choices of field %d must be a list of %d at most", i+1, maxChoices)
		}
		if kind != pagetemplates.Choice && len(options) > 0 {
			return fmt.Errorf("field %d is not a choice, so it has no choices", i+1)
		}
		for _, o := range options {
			if err := nameShape(o, maxAlias); err != nil {
				return fmt.Errorf("a choice of field %d %w", i+1, err)
			}
		}
	}
	return nil
}

// templateFields reads a template's fields as stored.
func templateFields(stored any) []pagetemplates.Field {
	text, _ := stored.(jsonText)
	var out []pagetemplates.Field
	_ = json.Unmarshal([]byte(text), &out)
	return out
}
