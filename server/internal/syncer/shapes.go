package syncer

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/find"
	"github.com/locodarwin/preston/server/internal/notetemplates"
)

// The shapes of the kJSON fields. A value the app cannot read would break
// the note for everyone who opens it, so a write is refused unless each
// part the app reads has its JSON type. Keys the app does not know are
// left alone, for a newer app. Values arrive decoded with UseNumber.

// themeShape: a notebook theme's body is a theme document that passes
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

// shapeKinds are what a drawing's shapes may be (web/src/lib/drawing/model.ts). A group or a
// layer is a row too, and what is in one names it in its style.
var shapeKinds = []string{"rect", "ellipse", "diamond", "cylinder", "text", "sticky", "arrow", "line", "pen", "image",
	"triangle", "parallelogram", "trapezoid", "pentagon", "hexagon", "octagon", "star", "cross", "cloud", "bubble", "arrow-block",
	"path", "group", "layer"}

// maxCoordinate bounds where a shape may be in its drawing, either way.
const maxCoordinate = 1_000_000

// coordinate: a finite JSON number within maxCoordinate of the origin.
func coordinate(v any) bool { return within(v, -maxCoordinate, maxCoordinate) }

// within: a finite JSON number from least to most.
func within(v any, least, most float64) bool {
	n, ok := v.(json.Number)
	if !ok {
		return false
	}
	f, err := n.Float64()
	return err == nil && !math.IsNaN(f) && f >= least && f <= most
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

// maxPoints bounds a pen stroke's points, and a path's.
const maxPoints = 5_000

var pointsSchema = []string{"type: array", "maxItems: 5000", "items:", "  type: array", "  minItems: 1", "  maxItems: 6", "  items: { type: number }"}

// pointsShape: a list of at most maxPoints [x, y] pairs of numbers. A path's
// (checkShape keeps the rest to pairs) may have its handles after them, and
// begins each of its parts with [0], or [1] for a closed one.
func pointsShape(v any) error {
	list, ok := v.([]any)
	if !ok {
		return errors.New("must be a list of [x, y] points")
	}
	if len(list) > maxPoints {
		return fmt.Errorf("holds %d points at most", maxPoints)
	}
	for i, p := range list {
		point, ok := p.([]any)
		switch {
		case ok && len(point) == 1 && (point[0] == json.Number("0") || point[0] == json.Number("1")):
		case !ok || len(point) != 2 && len(point) != 6:
			return fmt.Errorf("point %d must be [x, y], two numbers", i+1)
		default:
			for _, n := range point {
				if !coordinate(n) {
					return fmt.Errorf("point %d must be numbers within %d of 0", i+1, maxCoordinate)
				}
			}
		}
	}
	return nil
}

// onlyPairs: whether stored points are all [x, y], as those of anything but a
// path must be.
func onlyPairs(points any) bool {
	text, _ := points.(jsonText)
	var list [][]json.Number
	if text == "" || json.Unmarshal([]byte(text), &list) != nil {
		return true
	}
	for _, p := range list {
		if len(p) != 2 {
			return false
		}
	}
	return true
}

// drawingStyleChoices are the parts of a shape's style that take one of a
// few words.
var drawingStyleChoices = map[string][]string{
	"size":     {"s", "m", "l"},
	"route":    {"straight", "elbow", "curved"},
	"start":    {"none", "arrow"},
	"end":      {"none", "arrow"},
	"dash":     {"solid", "dashed", "dotted"},
	"fromSide": {"top", "right", "bottom", "left"},
	"toSide":   {"top", "right", "bottom", "left"},
	"cap":      {"round", "square"},
	"join":     {"round", "bevel"},
	"rule":     {"evenodd"},
	"align":    {"left", "center", "right"},
	"font":     {"sans", "serif", "mono"},
}

// drawingStyleNumbers are those that take a number, with the least and most
// it may be.
var drawingStyleNumbers = map[string][2]float64{
	"turn": {-360, 360}, "opacity": {0, 1}, "width": {0, 1000}, "radius": {0, 10_000}, "px": {4, 400},
}

// drawingColor is a color of the theme by its name, or one of its own. The app
// writes it into SVG: nothing else may be one, so no address ever is. Rows from
// before this was checked may name one with a capital, such as "Yellow", and an
// app sends the whole style back when any of it changes.
var drawingColor = regexp.MustCompile(`^(?:[A-Za-z0-9-]{1,40}|#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?)$`)

// maxShapeName bounds the name a shape, group or layer has in the list.
const maxShapeName = 80

var drawingStyleSchema = []string{"type: object", "properties:",
	"  fill: { type: string }", "  stroke: { type: string }",
	"  rounded: { type: boolean }", "  bold: { type: boolean }", "  italic: { type: boolean }",
	"  size: { type: string, enum: [s, m, l] }", "  route: { type: string, enum: [straight, elbow, curved] }",
	"  start: { type: string, enum: [none, arrow] }", "  end: { type: string, enum: [none, arrow] }",
	"  dash: { type: string, enum: [solid, dashed, dotted] }",
	"  fromSide: { type: string, enum: [top, right, bottom, left] }", "  toSide: { type: string, enum: [top, right, bottom, left] }",
	"  in: { type: string, description: \"The group or layer it is in. With none, or one that is gone, it is in the first layer.\" }",
	"  name: { type: string, maxLength: 80 }", "  hidden: { type: boolean }", "  locked: { type: boolean }",
	"  base: { type: boolean, description: \"On a layer: it is the first, which holds all that names none.\" }",
	"  turn: { type: number, minimum: -360, maximum: 360, description: \"Degrees it is turned about its middle, clockwise.\" }",
	"  flipX: { type: boolean }", "  flipY: { type: boolean }",
	"  opacity: { type: number, minimum: 0, maximum: 1 }", "  width: { type: number, minimum: 0, maximum: 1000 }", "  radius: { type: number, minimum: 0, maximum: 10000 }",
	"  dashes: { type: array, maxItems: 16, items: { type: number, minimum: 0 }, description: \"Dashes and gaps in pixels, in place of dash.\" }",
	"  cap: { type: string, enum: [round, square] }", "  join: { type: string, enum: [round, bevel] }", "  rule: { type: string, enum: [evenodd] }",
	"  frame: { type: array, minItems: 2, maxItems: 2, items: { type: number, minimum: 0 }, description: \"The width and height that points are written for. They stretch with the box.\" }",
	"  align: { type: string, enum: [left, center, right] }", "  px: { type: number, minimum: 4, maximum: 400, description: \"The size of its words in pixels, in place of size.\" }",
	"  font: { type: string, enum: [sans, serif, mono] }", "  color: { type: string, description: \"The color of its words.\" }"}

// drawingStyleShape: an object whose known parts have their types; the
// rest is left for a newer app.
func drawingStyleShape(v any) error {
	style, ok := v.(map[string]any)
	if !ok {
		return errors.New("must be an object")
	}
	for name, part := range style {
		switch name {
		case "fill", "stroke", "color":
			if s, ok := part.(string); !ok || !drawingColor.MatchString(s) {
				return fmt.Errorf("%s must be a color's name, or a color such as #1f6b4c", name)
			}
		case "rounded", "bold", "italic", "hidden", "locked", "base", "flipX", "flipY":
			if _, ok := part.(bool); !ok {
				return fmt.Errorf("%s must be true or false", name)
			}
		case "in":
			if s, _ := part.(string); !idPattern.MatchString(s) {
				return errors.New("in must be the ID of a group or layer")
			}
		case "name":
			if err := nameShape(part, maxShapeName); err != nil {
				return fmt.Errorf("the name %w", err)
			}
		case "dashes", "frame":
			list, ok := part.([]any)
			if !ok || len(list) > 16 || name == "frame" && len(list) != 2 ||
				slices.ContainsFunc(list, func(n any) bool { return !within(n, 0, maxCoordinate) }) {
				return fmt.Errorf("%s must be a list of numbers, none of them negative", name)
			}
		default:
			if span, known := drawingStyleNumbers[name]; known && !within(part, span[0], span[1]) {
				return fmt.Errorf("%s must be a number from %g to %g", name, span[0], span[1])
			}
			if choices, known := drawingStyleChoices[name]; known {
				if s, ok := part.(string); !ok || !slices.Contains(choices, s) {
					return fmt.Errorf("%s must be one of %s", name, strings.Join(choices, ", "))
				}
			}
		}
	}
	return nil
}

// maxAliases bounds a note's other names, and maxAlias the characters of one.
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
	"    id: { type: string, maxLength: 64, description: \"The field's own ID, which the notes' values name in field_id: drawn when it is added, and never used for another.\" }",
	"    name: { type: string, minLength: 1, maxLength: 200 }",
	"    kind: { type: string, enum: [short_text, long_text, number, date, choice, link, picture], description: \"What it holds: one line, any text, a number, a date as it was typed, one of its choices, a note, or one of the note's own pictures. It never changes for an id.\" }",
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
		if kind != notetemplates.Choice && len(options) > 0 {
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
func templateFields(stored any) []notetemplates.Field {
	text, _ := stored.(jsonText)
	var out []notetemplates.Field
	_ = json.Unmarshal([]byte(text), &out)
	return out
}

var filtersSchema = []string{"type: array", "maxItems: 4", "items:", "  type: object", "  required: [kind]", "  properties:",
	"    kind: { type: string, enum: [in, tag, date, by], description: \"What it goes by: the subnotebook, a tag, a date, or who made or last changed the note.\" }",
	"    id: { type: string, nullable: true, description: \"For in, the subnotebook, or null for your Unfiled; for by, the person.\" }",
	"    tag: { type: string, description: \"For tag: it, or one inside it.\" }",
	"    on: { type: string, enum: [changed, made], description: \"For date, which one.\" }",
	"    when: { type: string, enum: [today, week, month], description: \"For date: the day, week or month it is when the search is run. Without it, from and to.\" }",
	"    from: { type: string, description: \"For date: that day, as 2026-01-31, or later.\" }",
	"    to: { type: string, description: \"For date: that day or earlier.\" }"}

// filtersShape: what a saved search picks, one of each kind at most.
func filtersShape(v any) error {
	list, ok := v.([]any)
	if !ok {
		return errors.New("must be a list of filters")
	}
	seen := map[string]bool{}
	for i, item := range list {
		f, ok := item.(map[string]any)
		if !ok {
			return fmt.Errorf(`filter %d must be an object, such as {"kind":"tag","tag":"house"}`, i+1)
		}
		kind, _ := f["kind"].(string)
		if seen[kind] {
			return fmt.Errorf("two filters are of the kind %q", kind)
		}
		seen[kind] = true
		id, _ := f["id"].(string)
		wrong := func(what string) error { return fmt.Errorf("filter %d must have %s", i+1, what) }
		switch kind {
		case "in":
			if none, given := f["id"]; !given || none != nil && !idPattern.MatchString(id) {
				return wrong("the ID of a subnotebook, or null for Unfiled")
			}
		case "by":
			if !idPattern.MatchString(id) {
				return wrong("the ID of a person")
			}
		case "tag":
			tag, _ := f["tag"].(string)
			if err := checkTag(tag); err != nil {
				return fmt.Errorf("the tag of filter %d %w", i+1, err)
			}
		case "date":
			if on, _ := f["on"].(string); on != "changed" && on != "made" {
				return wrong("changed or made in on")
			}
			if when := f["when"]; when != nil && when != "today" && when != "week" && when != "month" {
				return wrong("today, week or month in when")
			}
			for _, k := range []string{"from", "to"} {
				if day := f[k]; day != nil {
					if s, _ := day.(string); !find.IsDay(s) {
						return wrong("a day, such as 2026-01-31, in " + k)
					}
				}
			}
		default:
			return fmt.Errorf("the kind of filter %d must be one of in, tag, date, by", i+1)
		}
	}
	return nil
}
