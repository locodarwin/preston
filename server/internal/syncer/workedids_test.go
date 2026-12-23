package syncer_test

import (
	"bytes"
	"encoding/json"
	"flag"
	"os"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/notetemplates"
	"github.com/locodarwin/preston/server/internal/syncer"
)

var updateIDs = flag.Bool("update", false, "write the IDs worked out here into shared/id-vectors.json")

// The web app works IDs out by the same cases.
func TestSharedIDVectors(t *testing.T) {
	raw, err := os.ReadFile("../../../shared/id-vectors.json")
	must(t, err)
	var v struct {
		Rows []struct {
			Entity     string
			NotebookID string `json:"notebook_id"`
			Fields     map[string]any
			ID         string
		}
		Templates []struct {
			NotebookID string `json:"notebook_id"`
			Key, ID    string
		}
	}
	must(t, json.Unmarshal(raw, &v))
	if *updateIDs {
		for _, c := range v.Rows {
			raw = bytes.ReplaceAll(raw, []byte(c.ID), []byte(syncer.WorkedID(c.Entity, c.NotebookID, c.Fields)))
		}
		for _, c := range v.Templates {
			raw = bytes.ReplaceAll(raw, []byte(c.ID), []byte(notetemplates.ID(c.NotebookID, c.Key)))
		}
		must(t, os.WriteFile("../../../shared/id-vectors.json", raw, 0o644))
		return
	}
	covered := map[string]bool{}
	for _, c := range v.Rows {
		covered[c.Entity] = true
		if got := syncer.WorkedID(c.Entity, c.NotebookID, c.Fields); got != c.ID {
			t.Errorf("%s %v: %s, want %s", c.Entity, c.Fields, got, c.ID)
		}
	}
	for _, e := range syncer.Describe() {
		if e.MadeFrom != "" && !covered[e.Name] {
			t.Errorf("no case for %s", e.Name)
		}
	}
	if len(v.Templates) != len(notetemplates.BuiltIn) {
		t.Errorf("%d templates, want %d", len(v.Templates), len(notetemplates.BuiltIn))
	}
	for i, c := range v.Templates {
		if got := notetemplates.ID(c.NotebookID, c.Key); got != c.ID || notetemplates.BuiltIn[i].Key != c.Key {
			t.Errorf("template %s: %s, want %s", c.Key, got, c.ID)
		}
	}
}

// The built-in templates pass every check a template of someone's own does,
// and each of their fields can go on a note.
func TestBuiltInTemplatesAreSound(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newTree(t, d)
		seen := map[string]bool{}
		for _, b := range notetemplates.BuiltIn {
			s.all("owner", op("note_template", uuid.NewString(), s.at(1, "a"), map[string]any{
				"name": b.Name, "color": b.Color, "fields": b.Fields, "body": b.Body, "sort_key": "a0"}))
			note := uuid.NewString()
			s.all("owner", op("note", note, s.at(1, "a"), newNote(s.subnotebook, nil, b.Name)))
			for _, f := range b.Fields {
				if seen[f.ID] {
					t.Errorf("two fields have the ID %s", f.ID)
				}
				seen[f.ID] = true
				s.all("owner", op("note_field", syncer.NoteFieldID(note, f.ID), s.at(1, "a"), fieldOn(note, f.ID, f.Name, f.Kind, "")))
			}
		}
	})
}
