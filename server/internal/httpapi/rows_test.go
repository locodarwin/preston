package httpapi

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// request makes one request with headers and returns the raw answer.
func (c *client) request(method, path string, body any, headers ...string) (*http.Response, []byte) {
	c.t.Helper()
	var r io.Reader
	switch b := body.(type) {
	case nil:
	case string:
		r = strings.NewReader(b)
	default:
		raw, _ := json.Marshal(b)
		r = bytes.NewReader(raw)
	}
	req, _ := http.NewRequest(method, c.base+path, r)
	req.Header.Set("Content-Type", "application/json")
	if c.origin != "" {
		req.Header.Set("Origin", c.origin)
	}
	for i := 0; i+1 < len(headers); i += 2 {
		req.Header.Set(headers[i], headers[i+1])
	}
	resp, err := c.http.Do(req)
	if err != nil {
		c.t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	raw, _ := io.ReadAll(resp.Body)
	return resp, raw
}

// row reads a row's fields as the JSON each was sent as.
func row(t *testing.T, raw []byte) map[string]json.RawMessage {
	t.Helper()
	var out map[string]json.RawMessage
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("not a row: %s", raw)
	}
	return out
}

func str(raw json.RawMessage) string {
	var s string
	_ = json.Unmarshal(raw, &s)
	return s
}

// note lists a collection and returns the IDs in the note, and next.
func (c *client) page(path string) ([]string, string) {
	c.t.Helper()
	resp, raw := c.request("GET", path, nil)
	if resp.StatusCode != 200 {
		c.t.Fatalf("GET %s = %d %s", path, resp.StatusCode, raw)
	}
	var p struct {
		Items []struct {
			ID string `json:"id"`
		} `json:"items"`
		Next string `json:"next"`
	}
	if err := json.Unmarshal(raw, &p); err != nil {
		c.t.Fatal(err)
	}
	ids := make([]string, len(p.Items))
	for i, it := range p.Items {
		ids[i] = it.ID
	}
	return ids, p.Next
}

// sampleJSON is a kJSON value whose key order and spacing a round trip
// must keep.
const sampleJSON = `{"b":1,"a":[1,2]}`

// sample is a value a create may give a field, or false to leave it out.
func sample(t *testing.T, e syncer.EntityInfo, f syncer.FieldInfo, made map[string]string, me string) (any, bool) {
	t.Helper()
	if f.ServerSet || f.Name == "deleted_at" || f.Name == "sort_key" || f.Name == "parent_id" {
		return nil, false
	}
	// What a row's other fields allow.
	switch e.Name + "." + f.Name {
	case "note_field.kind":
		return "long_text", true
	case "favorite.subnotebook_id":
		return nil, false // it is of a note
	}
	switch f.Kind {
	case "string":
		switch f.Name {
		case "source_id":
			return uuid.NewString(), true
		case "language":
			return "fr-CA", true
		case "icon":
			return "house", true
		case "day": // a daily note's
			return "2026-12-22", true
		}
		return "Sample", true
	case "text":
		return "Some words", true
	case "enum":
		return f.Enum[len(f.Enum)-1], true
	case "time":
		if f.Name == "locked_at" {
			return nil, false // a note's lock, which goes with locked_by
		}
		return "2026-10-28T09:30:00Z", true
	case "ref":
		// A row pointing at its own kind (a line's shapes) has none made yet.
		if made[f.Ref] == "" {
			return nil, false
		}
		return made[f.Ref], true
	case "bool":
		return true, true
	case "int":
		return 30, true
	case "self":
		return nil, false // filled in, or a shared view
	case "json":
		// Each in the shape its field takes, with keys out of order.
		switch f.Name {
		case "body": // a notebook theme's document
			return json.RawMessage(`{"name":"Sample","preston":"theme","version":1,"id":"` + uuid.NewString() + `","base":"calm"}`), true
		case "box": // a drawing's shape
			return json.RawMessage(`{"y":20,"x":-10,"w":160,"h":80}`), true
		case "points":
			return json.RawMessage(`[[0,0],[40,-12.5]]`), true
		case "tags":
			return json.RawMessage(`["harbor/t\u006fwn","2027"]`), true
		case "aliases":
			return json.RawMessage(`["Old Tom","the \u0063lerk"]`), true
		case "fields": // a note template's
			return json.RawMessage(`[{"name":"Home","id":"home","kind":"link"},{"id":"rank","name":"Rank","kind":"choice","choices":["First","Second"]}]`), true
		case "filters": // a saved search's
			return json.RawMessage(`[{"tag":"house","kind":"tag"},{"kind":"in","id":null}]`), true
		case "style":
			return json.RawMessage(`{"size":"m","fill":"yellow","rounded":true}`), true
		}
		return json.RawMessage(sampleJSON), true
	}
	t.Fatalf("no sample for %s.%s of kind %q", e.Name, f.Name, f.Kind)
	return nil, false
}

// changed is another value for a field, for a PATCH.
func changed(t *testing.T, f syncer.FieldInfo) any {
	t.Helper()
	if f.Name == "sort_key" {
		return "a5"
	}
	switch f.Kind {
	case "string", "text":
		return "Changed"
	case "enum":
		return f.Enum[0]
	case "time":
		return "2026-10-29T10:00:00Z"
	case "int":
		return 45
	case "bool":
		return false
	case "json":
		switch f.Name {
		case "box":
			return json.RawMessage(`{"x":8,"y":8,"w":40,"h":40}`)
		case "points":
			return json.RawMessage(`[[1,1],[2,2]]`)
		}
		return json.RawMessage(`{"changed":true}`)
	}
	t.Fatalf("no change for %s of kind %q", f.Name, f.Kind)
	return nil
}

// patchField is the field a round trip changes: the row's name, or else
// the first that a PATCH may set.
func patchField(e syncer.EntityInfo) (syncer.FieldInfo, bool) {
	var first *syncer.FieldInfo
	for _, f := range e.Fields {
		if f.Immutable || f.ServerSet || f.Name == "deleted_at" || f.Kind == "ref" {
			continue
		}
		if slices.Contains([]string{"title", "name", "text", "body", "filename"}, f.Name) {
			return f, true
		}
		if first == nil {
			first = &f
		}
	}
	if first == nil {
		return syncer.FieldInfo{}, false
	}
	return *first, true
}

// onlyAdded is an entity whose rows are only added and taken off: its ID is
// made from its fields, and none of them changes.
func onlyAdded(e syncer.EntityInfo) bool {
	return e.MadeFrom != "" && !slices.ContainsFunc(e.Fields, func(f syncer.FieldInfo) bool {
		return !f.Immutable && !f.ServerSet && f.Name != "deleted_at"
	})
}

// uploadTo uploads a small text file to an upload endpoint and returns
// the new row's ID.
func (s *testServer) uploadTo(t *testing.T, c *client, path string) string {
	t.Helper()
	var buf bytes.Buffer
	buf.WriteString("--x\r\nContent-Disposition: form-data; name=\"file\"; filename=\"notes.txt\"\r\nContent-Type: text/plain\r\n\r\nhello\r\n--x--\r\n")
	req, _ := http.NewRequest("POST", c.base+path, &buf)
	req.Header.Set("Content-Type", "multipart/form-data; boundary=x")
	req.Header.Set("Origin", c.origin)
	resp, err := c.http.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	var out map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&out)
	if resp.StatusCode != 201 {
		t.Fatalf("upload = %d %v", resp.StatusCode, out)
	}
	return out["id"].(string)
}

// uploadFile uploads a file to Files with the form fields given (sent
// first) and returns the answer: the file's row and its version's, or the
// error and its status.
func (s *testServer) uploadFile(t *testing.T, c *client, path string, fields map[string]string, name, content string) (int, map[string]any) {
	t.Helper()
	var buf bytes.Buffer
	for k, v := range fields {
		buf.WriteString("--x\r\nContent-Disposition: form-data; name=\"" + k + "\"\r\n\r\n" + v + "\r\n")
	}
	buf.WriteString("--x\r\nContent-Disposition: form-data; name=\"file\"; filename=\"" + name + "\"\r\nContent-Type: application/octet-stream\r\n\r\n" + content + "\r\n--x--\r\n")
	req, _ := http.NewRequest("POST", c.base+path, &buf)
	req.Header.Set("Content-Type", "multipart/form-data; boundary=x")
	req.Header.Set("Origin", c.origin)
	resp, err := c.http.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	var out map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&out)
	return resp.StatusCode, out
}

func TestRowsRoundTrip(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newServerOn(t, d)
		c := s.browser(t)
		s.setup(t, c)
		_, list := c.doList("GET", "/notebooks")
		ws := list[0]["id"].(string)
		me := c.userID()
		base := "/notebooks/" + ws + "/"
		made := map[string]string{}
		bodies := map[string]map[string]any{}

		for _, e := range syncer.Describe() {
			coll := base + e.Collection
			var id string
			body := map[string]any{}
			if e.ServerCreated {
				if resp, _ := c.request("POST", coll, map[string]any{"note_id": made["note"]}); resp.StatusCode == 201 || resp.StatusCode == 200 {
					t.Fatalf("POST %s = %d; it is made only by an upload", coll, resp.StatusCode)
				}
				switch e.Name {
				case "note_attachment":
					id = s.uploadTo(t, c, base+"notes/"+made["note"]+"/attachments")
				case "file":
					code, out := s.uploadFile(t, c, base+"file-uploads", map[string]string{"subnotebook_id": made["subnotebook"], "folder_id": made["folder"]}, "notes.txt", "hello")
					if code != 201 {
						t.Fatalf("upload to Files = %d %v", code, out)
					}
					id = out["file"].(map[string]any)["id"].(string)
					made["file_version"] = out["version"].(map[string]any)["id"].(string)
				case "file_version":
					id = made["file_version"]
				default:
					t.Fatalf("no upload for %s", e.Name)
				}
			} else {
				for _, f := range e.Fields {
					if v, ok := sample(t, e, f, made, me); ok {
						body[f.Name] = v
					}
				}
				resp, raw := c.request("POST", coll, body)
				if resp.StatusCode != 201 || resp.Header.Get("ETag") == "" {
					t.Fatalf("POST %s %v = %d %s", coll, body, resp.StatusCode, raw)
				}
				got := row(t, raw)
				id = str(got["id"])
				if loc := resp.Header.Get("Location"); loc != "/api/v1"+coll+"/"+id {
					t.Fatalf("Location = %q", loc)
				}
				if e.MadeFrom != "" {
					// Making it again is the same row.
					if resp, raw := c.request("POST", coll, body); resp.StatusCode != 200 || str(row(t, raw)["id"]) != id {
						t.Fatalf("POST %s again = %d %s", coll, resp.StatusCode, raw)
					}
				}
			}
			made[e.Name] = id
			bodies[e.Name] = body

			// GET is the body with the defaults filled in, JSON kept exact.
			resp, raw := c.request("GET", coll+"/"+id, nil)
			if resp.StatusCode != 200 || resp.Header.Get("ETag") == "" {
				t.Fatalf("GET %s = %d %s", id, resp.StatusCode, raw)
			}
			got := row(t, raw)
			extra := 3
			if e.Name == "note" {
				extra++ // its name, worked out
			}
			if len(got) != len(e.Fields)+extra || str(got["created_at"]) == "" || str(got["updated_at"]) == "" {
				t.Fatalf("%s row = %s", e.Name, raw)
			}
			for _, f := range e.Fields {
				want, given := body[f.Name]
				switch {
				case given:
					wantRaw, _ := json.Marshal(want)
					if string(got[f.Name]) != string(wantRaw) {
						t.Fatalf("%s.%s = %s, sent %s", e.Name, f.Name, got[f.Name], wantRaw)
					}
				case f.Name == "sort_key":
					if str(got[f.Name]) == "" {
						t.Fatalf("%s got no sort_key", e.Name)
					}
				case f.Kind == "self" && (f.Required || f.Name == "created_by"):
					if str(got[f.Name]) != me {
						t.Fatalf("%s.%s = %s, want the caller", e.Name, f.Name, got[f.Name])
					}
				case f.HasDefault && !e.ServerCreated:
					wantRaw, _ := json.Marshal(f.Default)
					if string(got[f.Name]) != string(wantRaw) {
						t.Fatalf("%s.%s = %s, want the default %s", e.Name, f.Name, got[f.Name], wantRaw)
					}
				}
			}
			etag := resp.Header.Get("ETag")
			for _, header := range []string{etag, "W/" + etag, `"other", ` + etag, "*"} {
				if resp, _ := c.request("GET", coll+"/"+id, nil, "If-None-Match", header); resp.StatusCode != 304 {
					t.Fatalf("GET with If-None-Match %s = %d", header, resp.StatusCode)
				}
			}
			if resp, _ := c.request("GET", coll+"/"+id, nil, "If-None-Match", `"other"`); resp.StatusCode != 200 {
				t.Fatalf("GET with another If-None-Match = %d", resp.StatusCode)
			}

			// Every filter finds it.
			for _, name := range e.Filters {
				value := string(got[name])
				if value == "null" {
					value = ""
				} else if strings.HasPrefix(value, `"`) {
					value = str(got[name])
				}
				ids, _ := c.page(coll + "?" + name + "=" + url.QueryEscape(value))
				if !slices.Contains(ids, id) {
					t.Fatalf("%s?%s=%s does not list %s", coll, name, value, id)
				}
			}

			// PATCH changes it, and its ETag.
			// A pair, as a note's file, is only added and removed.
			if f, ok := patchField(e); ok && !onlyAdded(e) {
				resp, raw := c.request("PATCH", coll+"/"+id, map[string]any{f.Name: changed(t, f)}, "If-Match", etag)
				if resp.StatusCode != 200 || resp.Header.Get("ETag") == etag {
					t.Fatalf("PATCH %s.%s = %d %s", e.Name, f.Name, resp.StatusCode, raw)
				}
				wantRaw, _ := json.Marshal(changed(t, f))
				if got := row(t, raw)[f.Name]; string(got) != string(wantRaw) {
					t.Fatalf("PATCH %s.%s gave %s, want %s", e.Name, f.Name, got, wantRaw)
				}
				// A weak tag never matches If-Match; * matches any version.
				if resp, _ := c.request("PATCH", coll+"/"+id, map[string]any{f.Name: changed(t, f)}, "If-Match", "W/"+resp.Header.Get("ETag")); resp.StatusCode != 412 {
					t.Fatalf("PATCH with a weak If-Match = %d", resp.StatusCode)
				}
				if resp, _ := c.request("PATCH", coll+"/"+id, map[string]any{f.Name: changed(t, f)}, "If-Match", "*"); resp.StatusCode != 200 {
					t.Fatalf("PATCH with If-Match * = %d", resp.StatusCode)
				}
				// The old version no longer matches.
				if resp, raw := c.request("PATCH", coll+"/"+id, map[string]any{f.Name: changed(t, f)}, "If-Match", etag); resp.StatusCode != 412 || !strings.Contains(string(raw), "precondition_failed") {
					t.Fatalf("PATCH with a stale If-Match = %d %s", resp.StatusCode, raw)
				}
			} else if resp, _ := c.request("PATCH", coll+"/"+id, map[string]any{"deleted_at": nil}); resp.StatusCode == 200 && onlyAdded(e) {
				t.Fatalf("PATCH %s answered; a pair is added and removed", e.Name)
			}
		}

		// Field filters and empty values on subnotebooks.
		subnotebooks := base + "subnotebooks"
		if ids, _ := c.page(base + "notes?subnotebook_id="); slices.Contains(ids, made["note"]) {
			t.Fatal("a note in a subnotebook is listed as in none")
		}
		for _, q := range []string{"?name=Sample", "?color=mauve", "?limit=0", "?limit=501", "?include_deleted=maybe", "?after=a%20b", "?include_deleted=true&include_deleted=false"} {
			if resp, raw := c.request("GET", subnotebooks+q, nil); resp.StatusCode != 400 || !strings.Contains(string(raw), `"invalid"`) {
				t.Fatalf("GET subnotebooks%s = %d %s", q, resp.StatusCode, raw)
			}
		}
		// Notes of one.
		for range 2 {
			if resp, raw := c.request("POST", subnotebooks, map[string]any{"name": "More"}); resp.StatusCode != 201 {
				t.Fatalf("POST subnotebook = %d %s", resp.StatusCode, raw)
			}
		}
		all, next := c.page(subnotebooks)
		if len(all) != 3 || next != "" { // the sample and these two
			t.Fatalf("subnotebooks = %v, next %q", all, next)
		}
		var paged []string
		for after := ""; ; {
			ids, next := c.page(subnotebooks + "?limit=1&after=" + after)
			paged = append(paged, ids...)
			if next == "" {
				break
			}
			after = next
		}
		if !slices.Equal(paged, all) {
			t.Fatalf("paged %v, all %v", paged, all)
		}

		// Bodies the API refuses.
		for _, b := range []any{"[1]", "not json", map[string]any{"name": ""}, map[string]any{"name": "x", "created_at": "2026-10-28T00:00:00Z"},
			map[string]any{"name": "x", "nonsense": 1}, map[string]any{"name": "x", "sort_key": "a00"}, map[string]any{"name": "x", "id": "not an id"}} {
			if resp, raw := c.request("POST", subnotebooks, b); resp.StatusCode != 400 {
				t.Fatalf("POST subnotebooks %v = %d %s", b, resp.StatusCode, raw)
			}
		}
		resp, raw := c.request("POST", subnotebooks, map[string]any{"name": ""})
		if !strings.Contains(string(raw), `"field":"name"`) {
			t.Fatalf("an invalid name names no field: %d %s", resp.StatusCode, raw)
		}
		if resp, raw := c.request("POST", subnotebooks, `{"name":"`+strings.Repeat("x", maxRowBody)+`"}`); resp.StatusCode != 400 || !strings.Contains(string(raw), "1 MiB") {
			t.Fatalf("an oversized body = %d %.200s", resp.StatusCode, raw)
		}
		for _, b := range []any{map[string]any{}, map[string]any{"id": uuid.NewString()}, map[string]any{"updated_at": nil}} {
			if resp, raw := c.request("PATCH", subnotebooks+"/"+made["subnotebook"], b); resp.StatusCode != 400 {
				t.Fatalf("PATCH subnotebook %v = %d %s", b, resp.StatusCode, raw)
			}
		}
		if resp, raw := c.request("POST", subnotebooks, map[string]any{"id": made["subnotebook"], "name": "Taken"}); resp.StatusCode != 409 {
			t.Fatalf("POST a taken ID = %d %s", resp.StatusCode, raw)
		}
		if resp, _ := c.request("GET", subnotebooks+"/"+uuid.NewString(), nil); resp.StatusCode != 404 {
			t.Fatalf("GET a missing subnotebook = %d", resp.StatusCode)
		}
		// A retry with the same key makes one subnotebook.
		first, raw1 := c.request("POST", subnotebooks, map[string]any{"name": "Once"}, "Idempotency-Key", "k1")
		again, raw2 := c.request("POST", subnotebooks, map[string]any{"name": "Once"}, "Idempotency-Key", "k1")
		if first.StatusCode != 201 || again.StatusCode != 200 || str(row(t, raw1)["id"]) != str(row(t, raw2)["id"]) {
			t.Fatalf("idempotent create = %d then %d: %s %s", first.StatusCode, again.StatusCode, raw1, raw2)
		}

		// Delete, in the trash, and back; children first, so they still list.
		entities := syncer.Describe()
		for i := len(entities) - 1; i >= 0; i-- {
			e := entities[i]
			coll, id := base+e.Collection, made[e.Name]
			if resp, raw := c.request("DELETE", coll+"/"+id, nil); resp.StatusCode != 204 {
				t.Fatalf("DELETE %s = %d %s", e.Name, resp.StatusCode, raw)
			}
			if resp, _ := c.request("DELETE", coll+"/"+id, nil); resp.StatusCode != 204 {
				t.Fatalf("DELETE %s again = %d", e.Name, resp.StatusCode)
			}
			resp, raw := c.request("GET", coll+"/"+id, nil)
			if resp.StatusCode != 200 || string(row(t, raw)["deleted_at"]) == "null" {
				t.Fatalf("GET deleted %s = %d %s", e.Name, resp.StatusCode, raw)
			}
			if ids, _ := c.page(coll); slices.Contains(ids, id) {
				t.Fatalf("deleted %s still listed", e.Name)
			}
			if ids, _ := c.page(coll + "?include_deleted=true"); !slices.Contains(ids, id) {
				t.Fatalf("deleted %s not listed with include_deleted", e.Name)
			}
			restore, method := map[string]any{"deleted_at": nil}, "PATCH"
			if onlyAdded(e) {
				restore, method = bodies[e.Name], "POST"
				if resp, raw := c.request(method, coll, restore); resp.StatusCode != 200 || string(row(t, raw)["deleted_at"]) != "null" {
					t.Fatalf("POST deleted %s again = %d %s", e.Name, resp.StatusCode, raw)
				}
				continue
			}
			if resp, raw := c.request(method, coll+"/"+id, restore); resp.StatusCode != 200 || string(row(t, raw)["deleted_at"]) != "null" {
				t.Fatalf("restore %s = %d %s", e.Name, resp.StatusCode, raw)
			}
		}

		// A note's file itself is under /file.
		if resp, raw := c.request("GET", base+"attachments/"+made["note_attachment"]+"/file", nil); resp.StatusCode != 200 || string(raw) != "hello" {
			t.Fatalf("download = %d %s", resp.StatusCode, raw)
		}
	})
}

func TestRowsPermissions(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newServerOn(t, d)
		owner := s.browser(t)
		s.setup(t, owner)
		_, team := owner.do("POST", "/notebooks", map[string]string{"name": "Team"})
		ws := team["id"].(string)
		base := "/notebooks/" + ws + "/"
		people := map[string]*client{"owner": owner}
		for _, role := range []string{"admin", "member", "guest", "lonely guest"} {
			c := s.browser(t)
			email := strings.ReplaceAll(role, " ", "-") + "@example.com"
			invite := role
			if role == "lonely guest" {
				invite = "guest"
			}
			if resp, body := owner.do("POST", "/notebooks/"+ws+"/invites", map[string]string{"email": email, "role": invite}); resp.StatusCode != 201 {
				t.Fatalf("invite %s = %d %v", role, resp.StatusCode, body)
			}
			if resp, body := c.do("POST", "/invites/accept", map[string]string{"token": s.mail.token(t), "name": role}); resp.StatusCode != 200 {
				t.Fatalf("%s joins = %d %v", role, resp.StatusCode, body)
			}
			people[role] = c
		}
		// Someone with an account here, in another notebook.
		outsider := s.browser(t)
		_, other := owner.do("POST", "/notebooks", map[string]string{"name": "Other"})
		owner.do("POST", "/notebooks/"+other["id"].(string)+"/invites", map[string]string{"email": "outsider@example.com", "role": "member"})
		if resp, body := outsider.do("POST", "/invites/accept", map[string]string{"token": s.mail.token(t), "name": "Outsider"}); resp.StatusCode != 200 {
			t.Fatalf("outsider joins elsewhere = %d %v", resp.StatusCode, body)
		}
		people["outsider"] = outsider
		people["signed out"] = s.browser(t)

		post := func(c *client, path string, body map[string]any) map[string]json.RawMessage {
			t.Helper()
			resp, raw := c.request("POST", base+path, body)
			if resp.StatusCode != 201 {
				t.Fatalf("POST %s = %d %s", path, resp.StatusCode, raw)
			}
			return row(t, raw)
		}
		shared := owner.subnotebook(ws, "Shared")
		private := owner.subnotebook(ws, "Private")
		if resp, _ := owner.do("PUT", "/notebooks/"+ws+"/subnotebooks/"+shared+"/guests/"+people["guest"].userID(), nil); resp.StatusCode != 204 {
			t.Fatalf("share = %d", resp.StatusCode)
		}
		note := owner.note(ws, shared, "Shared note")
		hidden := owner.note(ws, private, "Private note")

		// What each person may do to a note in the shared subnotebook.
		cases := []struct {
			who                                string
			list, get, create, update, deleted int
		}{
			{"owner", 200, 200, 201, 200, 204},
			{"admin", 200, 200, 201, 200, 204},
			{"member", 200, 200, 201, 200, 204},
			{"guest", 200, 200, 201, 200, 204},
			{"lonely guest", 200, 404, 403, 404, 404},
			{"outsider", 404, 404, 404, 404, 404},
			{"signed out", 401, 401, 401, 401, 401},
		}
		for _, c := range cases {
			p := people[c.who]
			got := []int{}
			resp, _ := p.request("GET", base+"notes", nil)
			got = append(got, resp.StatusCode)
			resp, _ = p.request("GET", base+"notes/"+note, nil)
			got = append(got, resp.StatusCode)
			resp, _ = p.request("POST", base+"notes", map[string]any{"title": "By " + c.who, "subnotebook_id": shared})
			got = append(got, resp.StatusCode)
			resp, _ = p.request("PATCH", base+"notes/"+note, map[string]any{"title": "Changed by " + c.who})
			got = append(got, resp.StatusCode)
			resp, _ = p.request("DELETE", base+"notes/"+note, nil)
			got = append(got, resp.StatusCode)
			if want := []int{c.list, c.get, c.create, c.update, c.deleted}; !slices.Equal(got, want) {
				t.Errorf("%s: list, get, create, update, delete = %v, want %v", c.who, got, want)
			}
			owner.request("PATCH", base+"notes/"+note, map[string]any{"deleted_at": nil})
		}

		// A guest lists only their subnotebook's notes, in full pages, and
		// cannot reach the rest or what only members change.
		guest := people["guest"]
		ids, _ := guest.page(base + "notes")
		for _, id := range ids {
			_, raw := owner.request("GET", base+"notes/"+id, nil)
			if str(row(t, raw)["subnotebook_id"]) != shared {
				t.Fatalf("the guest lists %s", raw)
			}
		}
		if len(ids) < 3 {
			t.Fatalf("the guest lists %d notes", len(ids))
		}
		if one, next := guest.page(base + "notes?limit=1"); len(one) != 1 || next == "" {
			t.Fatalf("a guest's page of one = %v, next %q", one, next)
		}
		if resp, _ := guest.request("PATCH", base+"notes/"+hidden, map[string]any{"title": "Mine"}); resp.StatusCode != 404 {
			t.Fatalf("guest PATCH of a note they cannot see = %d", resp.StatusCode)
		}
		if resp, _ := guest.request("POST", base+"note-templates", map[string]any{"name": "Mine"}); resp.StatusCode != 403 {
			t.Fatalf("guest POST note template = %d", resp.StatusCode)
		}
		if resp, _ := guest.request("POST", base+"notes", map[string]any{"title": "Mine", "subnotebook_id": private}); resp.StatusCode != 403 && resp.StatusCode != 404 {
			t.Fatalf("a guest adding to a subnotebook out of sight = %d", resp.StatusCode)
		}

		// Comments are their author's; admins may only delete them.
		note = owner.note(ws, "", "Notes")
		thread := str(post(people["member"], "note-threads", map[string]any{"note_id": note, "quote": ""})["id"])
		comment := str(post(people["member"], "note-comments", map[string]any{"note_id": note, "thread_id": thread, "body": "Mine"})["id"])
		if resp, _ := people["admin"].request("PATCH", base+"note-comments/"+comment, map[string]any{"body": "Edited"}); resp.StatusCode != 403 {
			t.Fatalf("admin editing a member's comment = %d", resp.StatusCode)
		}
		if resp, _ := people["member"].request("PATCH", base+"note-comments/"+comment, map[string]any{"body": "Edited"}); resp.StatusCode != 200 {
			t.Fatalf("author editing their comment = %d", resp.StatusCode)
		}
		if resp, raw := people["member"].request("POST", base+"note-comments", map[string]any{"note_id": note, "thread_id": thread, "body": "As someone", "author_id": owner.userID()}); resp.StatusCode != 403 {
			t.Fatalf("a comment as someone else = %d %s", resp.StatusCode, raw)
		}
		if resp, _ := people["admin"].request("DELETE", base+"note-comments/"+comment, nil); resp.StatusCode != 204 {
			t.Fatalf("admin deleting a member's comment = %d", resp.StatusCode)
		}

		// A guest never sees the notebook's templates.
		template := str(post(owner, "note-templates", map[string]any{"name": "The secret plan"})["id"])
		if resp, _ := guest.request("GET", base+"note-templates/"+template, nil); resp.StatusCode != 404 {
			t.Fatalf("a guest reading a template = %d", resp.StatusCode)
		}
		if ids, _ := guest.page(base + "note-templates"); len(ids) != 0 {
			t.Fatalf("a guest lists templates %v", ids)
		}

		// A script with the cookie must say where it comes from.
		bad := *owner
		bad.origin = "https://evil.example"
		if resp, raw := bad.request("POST", base+"notes", map[string]any{"title": "x"}); resp.StatusCode != 403 || !strings.Contains(string(raw), "bad_origin") {
			t.Fatalf("POST from another origin = %d %s", resp.StatusCode, raw)
		}
		bad.origin = ""
		if resp, raw := bad.request("PATCH", base+"notes/"+note, map[string]any{"title": "x"}); resp.StatusCode != 403 || !strings.Contains(string(raw), "bad_origin") {
			t.Fatalf("PATCH with no Origin = %d %s", resp.StatusCode, raw)
		}
		if resp, _ := bad.request("GET", base+"notes/"+note, nil); resp.StatusCode != 200 {
			t.Fatalf("GET with no Origin = %d", resp.StatusCode)
		}
	})
}

func TestRowsReachDevices(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newServerOn(t, d)
		owner := s.browser(t)
		s.setup(t, owner)
		_, team := owner.do("POST", "/notebooks", map[string]string{"name": "Team"})
		ws := team["id"].(string)
		base := "/notebooks/" + ws + "/"

		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		header := http.Header{"Origin": {owner.origin}}
		for _, c := range owner.http.Jar.Cookies(mustURL(s.URL)) {
			header.Add("Cookie", c.Name+"="+c.Value)
		}
		sock, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(s.URL, "http")+"/api/v1/sync/ws", &websocket.DialOptions{HTTPHeader: header})
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = sock.CloseNow() }()
		read := func() map[string]any {
			t.Helper()
			_, raw, err := sock.Read(ctx)
			if err != nil {
				t.Fatal(err)
			}
			var m map[string]any
			_ = json.Unmarshal(raw, &m)
			return m
		}
		read() // hello

		subnotebook := owner.subnotebook(ws, "Garden")
		read()
		resp, raw := owner.request("POST", base+"notes", map[string]any{"title": "From a script", "subnotebook_id": subnotebook})
		if resp.StatusCode != 201 {
			t.Fatalf("POST = %d %s", resp.StatusCode, raw)
		}
		note := str(row(t, raw)["id"])
		if m := read(); m["type"] != "poke" || m["notebook"] != ws {
			t.Fatalf("after a REST write the socket got %v", m)
		}
		_, snap := owner.do("GET", base+"sync/bootstrap?"+syncQ, nil)
		_, changes := owner.do("GET", fmt.Sprintf("%ssync/changes?"+syncQ+"&after=0&epoch=%s", base, url.QueryEscape(snap["epoch"].(string))), nil)
		got := changes["changes"].([]any)
		c := got[len(got)-1].(map[string]any)
		fields, clocks := c["fields"].(map[string]any), c["clocks"].(map[string]any)
		// Every field, the ones left out as well.
		if c["id"] != note || len(fields) != 19 {
			t.Fatalf("the change = %v", c)
		}
		for name, clock := range clocks {
			if !strings.HasSuffix(clock.(string), "-api") {
				t.Fatalf("%s stamped %v", name, clock)
			}
		}

		// A comment on a note someone wrote in brings its notifications.
		member := s.join(t, owner, ws, "dana@example.com", "Dana", "member")
		note = owner.note(ws, "", "Notes")
		_, thread := owner.do("POST", base+"note-threads", map[string]any{"note_id": note, "quote": ""})
		jobsBefore := countRows(t, s, "jobs")
		if resp, raw := member.request("POST", base+"note-comments", map[string]any{"note_id": note, "thread_id": thread["id"], "body": "Over to you"}); resp.StatusCode != 201 {
			t.Fatalf("comment = %d %s", resp.StatusCode, raw)
		}
		if countRows(t, s, "jobs") <= jobsBefore {
			t.Fatal("a comment through REST queued no notification")
		}

		// Moving a folder out of a guest's subnotebook resets their copy.
		guest := s.join(t, owner, ws, "gus@example.com", "Gus", "guest")
		shared, elsewhere := owner.subnotebook(ws, "Shared"), owner.subnotebook(ws, "Elsewhere")
		folder := owner.make(ws, "folders", map[string]any{"name": "Maps", "subnotebook_id": shared})
		owner.do("PUT", "/notebooks/"+ws+"/subnotebooks/"+shared+"/guests/"+guest.userID(), nil)
		_, gsnap := guest.do("GET", base+"sync/bootstrap?"+syncQ, nil)
		epoch, seq := url.QueryEscape(gsnap["epoch"].(string)), gsnap["seq"].(float64)
		if resp, raw := owner.request("PATCH", base+"folders/"+folder, map[string]any{"subnotebook_id": elsewhere}); resp.StatusCode != 200 {
			t.Fatalf("move = %d %s", resp.StatusCode, raw)
		}
		if resp, _ := guest.do("GET", fmt.Sprintf("%ssync/changes?"+syncQ+"&after=%d&epoch=%s", base, int64(seq), epoch), nil); resp.StatusCode != 410 {
			t.Fatalf("the guest's pull after a move out of sight = %d, want 410", resp.StatusCode)
		}
	})
}

func countRows(t *testing.T, s *testServer, table string) int {
	t.Helper()
	var n int
	if err := s.st.DB().QueryRowContext(context.Background(), "SELECT COUNT(*) FROM "+table).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestRowsRateLimit(t *testing.T) {
	s := newServerWith(t, dbtest.Open(t), func(d *Deps) { d.APIWritesPerMinute = 1 })
	c := s.browser(t)
	s.setup(t, c)
	_, list := c.doList("GET", "/notebooks")
	subnotebooks := "/notebooks/" + list[0]["id"].(string) + "/subnotebooks"
	for i := range 2 {
		if resp, raw := c.request("POST", subnotebooks, map[string]any{"name": "Fine"}); resp.StatusCode != 201 {
			t.Fatalf("write %d = %d %s", i, resp.StatusCode, raw)
		}
	}
	resp, raw := c.request("POST", subnotebooks, map[string]any{"name": "Too many"})
	if resp.StatusCode != 429 || resp.Header.Get("Retry-After") != "60" || !strings.Contains(string(raw), "rate_limited") {
		t.Fatalf("third write = %d %v %s", resp.StatusCode, resp.Header, raw)
	}
	// Reads have their own allowance, and sync is not limited.
	if resp, _ := c.request("GET", subnotebooks, nil); resp.StatusCode != 200 {
		t.Fatalf("read after writes = %d", resp.StatusCode)
	}
}

func TestAPIDocsRoute(t *testing.T) {
	h := newTest(t, Deps{})
	rec := get(h, "/api/docs")
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `id="app"`) || !strings.Contains(rec.Header().Get("Content-Security-Policy"), "script-src 'self'") {
		t.Fatalf("/api/docs = %d %v", rec.Code, rec.Header())
	}
	rec = get(h, "/api/v1/openapi.json")
	if rec.Code != 200 || rec.Header().Get("Cache-Control") != "no-cache" || !bytes.Equal(rec.Body.Bytes(), openAPI) {
		t.Fatalf("/api/v1/openapi.json = %d %v", rec.Code, rec.Header())
	}
	// Compressed once, ahead, for browsers that take gzip.
	req := httptest.NewRequest("GET", "/api/v1/openapi.json", nil)
	req.Header.Set("Accept-Encoding", "gzip, br")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Header().Get("Content-Encoding") != "gzip" || rec.Header().Get("Vary") != "Accept-Encoding" {
		t.Fatalf("compressed spec headers = %v", rec.Header())
	}
	gz, err := gzip.NewReader(rec.Body)
	if err != nil {
		t.Fatal(err)
	}
	plain, err := io.ReadAll(gz)
	if err != nil || !bytes.Equal(plain, openAPI) {
		t.Fatalf("the compressed spec is not the spec: %v", err)
	}
	var spec struct {
		Paths map[string]any `json:"paths"`
	}
	if err := json.Unmarshal(openAPI, &spec); err != nil || spec.Paths["/notebooks/{notebookId}/notes/{noteId}"] == nil {
		t.Fatalf("the embedded spec has no note endpoints: %v", err)
	}
	if rec := get(h, "/api/docsx"); rec.Code != 404 {
		t.Fatalf("/api/docsx = %d", rec.Code)
	}
}

// A note takes a body as long as one may be in any script, as
// itself or written as JSON escapes, and no request of any size: what is too
// long is refused as that, and other rows keep to a smaller limit.
func TestAWholeBodyFitsInARequest(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newServerOn(t, d)
		c := s.browser(t)
		s.setup(t, c)
		_, ws := c.do("POST", "/notebooks", map[string]string{"name": "Team"})
		root := "/notebooks/" + ws["id"].(string)
		_, subnotebook := c.do("POST", root+"/subnotebooks", map[string]any{"name": "Garden"})
		_, made := c.do("POST", root+"/notes", map[string]any{"subnotebook_id": subnotebook["id"]})
		note := root + "/notes/" + made["id"].(string)
		const long = 1_000_000
		japanese := strings.Repeat("\u6625", long)
		for what, body := range map[string]string{
			"Cyrillic":             strings.Repeat("\u0436", long),
			"Japanese":             japanese,
			"Japanese, as escapes": strings.Repeat(`\u6625`, long),
		} {
			if resp, raw := c.request("PATCH", note, `{"body":"`+body+`"}`); resp.StatusCode != 200 {
				t.Errorf("a whole body in %s = %d %.200s", what, resp.StatusCode, raw)
			}
		}
		if resp, raw := c.request("PATCH", note, `{"body":"`+japanese+`x"}`); resp.StatusCode != 400 || !strings.Contains(string(raw), "at most 1000000 characters") {
			t.Errorf("one character more = %d %.200s", resp.StatusCode, raw)
		}
		if resp, raw := c.request("PATCH", note, `{"body":"`+strings.Repeat("x", maxTextBody)+`"}`); resp.StatusCode != 400 || !strings.Contains(string(raw), "8 MiB") {
			t.Errorf("a body past the limit = %d %.200s", resp.StatusCode, raw)
		}
		if resp, raw := c.request("PATCH", root+"/subnotebooks/"+subnotebook["id"].(string), `{"description":"`+japanese+`"}`); resp.StatusCode != 400 || !strings.Contains(string(raw), "1 MiB") {
			t.Errorf("a subnotebook's description = %d %.200s", resp.StatusCode, raw)
		}
	})
}

// The largest row a document may have reaches the server in a push, and is
// answered by itself; it isn't the push that is refused.
func TestTheLargestRowFitsInAPush(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newServerOn(t, d)
		c := s.browser(t)
		s.setup(t, c)
		_, ws := c.do("POST", "/notebooks", map[string]string{"name": "Team"})
		push := func(chars int) (*http.Response, map[string]any) {
			return c.do("POST", "/notebooks/"+ws["id"].(string)+"/sync/push", map[string]any{"schema": syncer.Schema, "ops": []any{map[string]any{
				"opId": uuid.NewString(), "entity": "note_update", "id": uuid.NewString(), "hlc": hlcNow("phone"),
				"fields": map[string]any{"note_id": uuid.NewString(), "data": strings.Repeat("A", chars)},
			}}})
		}
		if resp, body := push(4_400_000); resp.StatusCode != 200 || len(body["results"].([]any)) != 1 {
			t.Errorf("the largest row = %d %v", resp.StatusCode, body)
		}
		if resp, _ := push(maxPush); resp.StatusCode != 400 {
			t.Errorf("a push past its limit = %d", resp.StatusCode)
		}
	})
}

// A list of notes is searched by its address, by the days of the person's own time zone.
func TestSearchingNotes(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newServerOn(t, d)
		owner := s.browser(t)
		s.setup(t, owner)
		_, team := owner.do("POST", "/notebooks", map[string]string{"name": "Team"})
		ws := team["id"].(string)
		subnotebook := owner.subnotebook(ws, "Garden")
		for _, title := range []string{"Cold frame", "Seeds"} {
			if resp, raw := owner.request("POST", "/notebooks/"+ws+"/notes", map[string]any{"title": title, "subnotebook_id": subnotebook, "tags": []string{"plan"}}); resp.StatusCode != 201 {
				t.Fatalf("POST = %d %s", resp.StatusCode, raw)
			}
		}
		for query, want := range map[string][]string{
			"q=c%C3%B4ld": {"Cold frame"}, "tag=plan&q=-seeds": {"Cold frame"}, "q=&limit=500": {"Seeds", "Cold frame"},
			"made_from=2020-01-01&changed_to=2020-01-01": {}, "q=cold&subnotebook_id=": {},
		} {
			resp, body := owner.do("GET", "/notebooks/"+ws+"/notes?"+query, nil)
			got := []string{}
			items, _ := body["items"].([]any)
			for _, i := range items {
				got = append(got, i.(map[string]any)["title"].(string))
			}
			if resp.StatusCode != 200 || !slices.Equal(got, want) {
				t.Errorf("%s = %d %v, want %v", query, resp.StatusCode, got, want)
			}
		}
		for _, query := range []string{"made_to=soon", "q=a&q=b", "words=x"} {
			if resp, body := owner.do("GET", "/notebooks/"+ws+"/notes?"+query, nil); resp.StatusCode != 400 {
				t.Errorf("%s = %d %v", query, resp.StatusCode, body)
			}
		}
		// Only notes are searched.
		if resp, _ := owner.do("GET", "/notebooks/"+ws+"/subnotebooks?q=garden", nil); resp.StatusCode != 400 {
			t.Errorf("subnotebooks are searched: %d", resp.StatusCode)
		}
	})
}
