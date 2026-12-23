package syncer_test

import (
	"encoding/json"
	"os"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/pagetemplates"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// The web app works IDs out by the same cases.
func TestSharedIDVectors(t *testing.T) {
	raw, err := os.ReadFile("../../../shared/id-vectors.json")
	must(t, err)
	var v struct {
		Rows []struct {
			Entity    string
			LibraryID string `json:"library_id"`
			Fields    map[string]any
			ID        string
		}
		Templates []struct {
			LibraryID string `json:"library_id"`
			Key, ID   string
		}
	}
	must(t, json.Unmarshal(raw, &v))
	covered := map[string]bool{}
	for _, c := range v.Rows {
		covered[c.Entity] = true
		if got := syncer.WorkedID(c.Entity, c.LibraryID, c.Fields); got != c.ID {
			t.Errorf("%s %v: %s, want %s", c.Entity, c.Fields, got, c.ID)
		}
	}
	for _, e := range syncer.Describe() {
		if e.MadeFrom != "" && !covered[e.Name] {
			t.Errorf("no case for %s", e.Name)
		}
	}
	if len(v.Templates) != len(pagetemplates.BuiltIn) {
		t.Errorf("%d templates, want %d", len(v.Templates), len(pagetemplates.BuiltIn))
	}
	for i, c := range v.Templates {
		if got := pagetemplates.ID(c.LibraryID, c.Key); got != c.ID || pagetemplates.BuiltIn[i].Key != c.Key {
			t.Errorf("template %s: %s, want %s", c.Key, got, c.ID)
		}
	}
}

// The built-in templates pass every check a template of someone's own does,
// and each of their fields can go on a page.
func TestBuiltInTemplatesAreSound(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newSaga(t, d)
		seen := map[string]bool{}
		for _, b := range pagetemplates.BuiltIn {
			s.all("owner", op("page_template", uuid.NewString(), s.at(1, "a"), map[string]any{
				"name": b.Name, "color": b.Color, "recognized": b.Recognized, "fields": b.Fields, "body": b.Body, "sort_key": "a0"}))
			page := uuid.NewString()
			s.all("owner", op("page", page, s.at(1, "a"), newPage(s.project, nil, b.Name)))
			for _, f := range b.Fields {
				if seen[f.ID] {
					t.Errorf("two fields have the ID %s", f.ID)
				}
				seen[f.ID] = true
				s.all("owner", op("page_field", syncer.PageFieldID(page, f.ID), s.at(1, "a"), fieldOn(page, f.ID, f.Name, f.Kind, "")))
			}
		}
	})
}
