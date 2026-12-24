package httpapi

import (
	"encoding/json"
	"maps"
	"net/http"
	"strings"
	"testing"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer/places"
)

// tokenRoutes says of every endpoint what a token may do there: "read" for any token,
// "write" for one that can write, "none" for no token, and "whole" as read but only for a
// person's token that reaches the whole notebook. A new endpoint is put here by whoever
// makes it, who then has thought about it.
var tokenRoutes = map[string]string{
	"POST /link-titles":                  "none",
	"GET /me/email-in":                   "none",
	"POST /me/email-in":                  "none",
	"PUT /me/email-in":                   "none",
	"DELETE /me/email-in":                "none",
	"GET /admin/asking":                  "none",
	"PUT /admin/asking":                  "none",
	"POST /admin/asking/try":             "none",
	"GET /asking":                        "none",
	"PUT /asking/own":                    "none",
	"POST /asking/questions":             "none",
	"POST /asking/close":                 "none",
	"PUT /notebooks/{notebookId}/asking": "none",
	"POST /notebooks/{notebookId}/attachments/{attachmentId}/words": "none",
	"POST /notebooks/{notebookId}/notes/{noteId}/summary":           "none",
	"POST /admin/backups":                                         "none",
	"GET /admin/files":                                            "none",
	"PUT /admin/files":                                            "none",
	"GET /admin/invites":                                          "none",
	"DELETE /admin/invites/{inviteId}":                            "none",
	"GET /admin/second-step":                                      "none",
	"PUT /admin/second-step":                                      "none",
	"GET /admin/sign-in/organization":                             "none",
	"PUT /admin/sign-in/organization":                             "none",
	"POST /admin/sign-in/organization/off":                        "none",
	"POST /admin/sign-in/organization/try":                        "none",
	"GET /admin/status":                                           "none",
	"GET /admin/users":                                            "none",
	"PATCH /admin/users/{userId}":                                 "none",
	"DELETE /admin/users/{userId}/avatar":                         "none",
	"POST /admin/users/{userId}/organization/unlink":              "none",
	"POST /admin/users/{userId}/second-step/remind":               "none",
	"POST /admin/users/{userId}/second-step/reset":                "none",
	"POST /admin/users/{userId}/sign-out":                         "none",
	"POST /auth/app-code":                                         "none",
	"POST /auth/desktop/code":                                     "none",
	"POST /auth/desktop/finish":                                   "none",
	"POST /auth/email/peek":                                       "none",
	"POST /auth/email/verify":                                     "none",
	"GET /auth/local":                                             "none",
	"POST /auth/magic-link":                                       "none",
	"POST /auth/magic-link/peek":                                  "none",
	"POST /auth/magic-link/verify":                                "none",
	"POST /auth/oidc/begin":                                       "none",
	"POST /auth/oidc/finish":                                      "none",
	"POST /auth/passkey/begin":                                    "none",
	"POST /auth/passkey/finish":                                   "none",
	"GET /auth/second-step":                                       "none",
	"POST /auth/second-step/code":                                 "none",
	"POST /auth/second-step/key/begin":                            "none",
	"POST /auth/second-step/key/finish":                           "none",
	"POST /auth/second-step/recovery":                             "none",
	"POST /auth/setup":                                            "none",
	"POST /auth/sign-out":                                         "none",
	"GET /auth/state":                                             "none",
	"GET /avatars/{avatarKey}":                                    "none",
	"GET /instance":                                               "read",
	"POST /invites/accept":                                        "none",
	"POST /invites/preview":                                       "none",
	"GET /me":                                                     "read",
	"PATCH /me":                                                   "none",
	"DELETE /me/avatar":                                           "none",
	"PUT /me/avatar":                                              "none",
	"POST /me/delete":                                             "none",
	"GET /me/deletion":                                            "none",
	"POST /me/email":                                              "none",
	"GET /me/notifications":                                       "none",
	"POST /me/notifications/clear":                                "none",
	"POST /me/notifications/read-all":                             "none",
	"DELETE /me/notifications/{notificationId}":                   "none",
	"POST /me/notifications/{notificationId}/read":                "none",
	"GET /me/passkeys":                                            "none",
	"POST /me/passkeys/begin":                                     "none",
	"POST /me/passkeys/finish":                                    "none",
	"DELETE /me/passkeys/{passkeyId}":                             "none",
	"PATCH /me/passkeys/{passkeyId}":                              "none",
	"GET /me/second-step":                                         "none",
	"POST /me/second-step/apps":                                   "none",
	"POST /me/second-step/apps/{setupId}":                         "none",
	"POST /me/second-step/keys/begin":                             "none",
	"POST /me/second-step/keys/finish":                            "none",
	"POST /me/second-step/recovery-codes":                         "none",
	"DELETE /me/second-step/steps/{stepId}":                       "none",
	"PATCH /me/second-step/steps/{stepId}":                        "none",
	"GET /me/security-events":                                     "none",
	"GET /me/sessions":                                            "none",
	"DELETE /me/sessions/{sessionId}":                             "none",
	"GET /me/settings/notifications":                              "none",
	"PUT /me/settings/notifications":                              "none",
	"POST /me/settings/notifications/test-email":                  "none",
	"PATCH /me/settings/preferences":                              "none",
	"GET /me/themes":                                              "none",
	"DELETE /me/themes/{themeId}":                                 "none",
	"GET /me/themes/{themeId}":                                    "none",
	"PUT /me/themes/{themeId}":                                    "none",
	"PUT /me/timezone":                                            "none",
	"GET /me/tokens":                                              "none",
	"POST /me/tokens":                                             "none",
	"DELETE /me/tokens/{tokenId}":                                 "none",
	"PATCH /me/tokens/{tokenId}":                                  "none",
	"GET /notebooks":                                              "read",
	"POST /notebooks":                                             "none",
	"DELETE /notebooks/{notebookId}":                              "none",
	"PATCH /notebooks/{notebookId}":                               "none",
	"GET /notebooks/{notebookId}/attachments/{attachmentId}/file": "read",
	"PUT /notebooks/{notebookId}/daily-notes/{day}":               "write",
	"GET /notebooks/{notebookId}/dictionary-words":                "whole",
	"POST /notebooks/{notebookId}/dictionary-words":               "whole",
	"DELETE /notebooks/{notebookId}/dictionary-words/{dictionaryWordId}":          "whole",
	"GET /notebooks/{notebookId}/dictionary-words/{dictionaryWordId}":             "whole",
	"PATCH /notebooks/{notebookId}/dictionary-words/{dictionaryWordId}":           "whole",
	"GET /notebooks/{notebookId}/drawing-shapes":                                  "read",
	"POST /notebooks/{notebookId}/drawing-shapes":                                 "write",
	"DELETE /notebooks/{notebookId}/drawing-shapes/{drawingShapeId}":              "write",
	"GET /notebooks/{notebookId}/drawing-shapes/{drawingShapeId}":                 "read",
	"PATCH /notebooks/{notebookId}/drawing-shapes/{drawingShapeId}":               "write",
	"GET /notebooks/{notebookId}/favorites":                                       "whole",
	"POST /notebooks/{notebookId}/favorites":                                      "whole",
	"DELETE /notebooks/{notebookId}/favorites/{favoriteId}":                       "whole",
	"GET /notebooks/{notebookId}/favorites/{favoriteId}":                          "whole",
	"PATCH /notebooks/{notebookId}/favorites/{favoriteId}":                        "whole",
	"POST /notebooks/{notebookId}/file-saves":                                     "write",
	"POST /notebooks/{notebookId}/file-uploads":                                   "write",
	"GET /notebooks/{notebookId}/file-uses":                                       "none",
	"GET /notebooks/{notebookId}/file-versions":                                   "read",
	"DELETE /notebooks/{notebookId}/file-versions/{fileVersionId}":                "write",
	"GET /notebooks/{notebookId}/file-versions/{fileVersionId}":                   "read",
	"PATCH /notebooks/{notebookId}/file-versions/{fileVersionId}":                 "write",
	"GET /notebooks/{notebookId}/file-versions/{fileVersionId}/file":              "read",
	"GET /notebooks/{notebookId}/files":                                           "read",
	"GET /notebooks/{notebookId}/files-usage":                                     "whole",
	"DELETE /notebooks/{notebookId}/files/{fileId}":                               "write",
	"GET /notebooks/{notebookId}/files/{fileId}":                                  "read",
	"PATCH /notebooks/{notebookId}/files/{fileId}":                                "write",
	"POST /notebooks/{notebookId}/files/{fileId}/check-in":                        "write",
	"POST /notebooks/{notebookId}/files/{fileId}/check-out":                       "write",
	"POST /notebooks/{notebookId}/files/{fileId}/versions":                        "write",
	"GET /notebooks/{notebookId}/folders":                                         "read",
	"POST /notebooks/{notebookId}/folders":                                        "write",
	"DELETE /notebooks/{notebookId}/folders/{folderId}":                           "write",
	"GET /notebooks/{notebookId}/folders/{folderId}":                              "read",
	"PATCH /notebooks/{notebookId}/folders/{folderId}":                            "write",
	"GET /notebooks/{notebookId}/former-members":                                  "none",
	"GET /notebooks/{notebookId}/invites":                                         "none",
	"POST /notebooks/{notebookId}/invites":                                        "none",
	"DELETE /notebooks/{notebookId}/invites/{inviteId}":                           "none",
	"GET /notebooks/{notebookId}/members":                                         "whole",
	"DELETE /notebooks/{notebookId}/members/{userId}":                             "none",
	"PATCH /notebooks/{notebookId}/members/{userId}":                              "none",
	"GET /notebooks/{notebookId}/note-attachments":                                "read",
	"DELETE /notebooks/{notebookId}/note-attachments/{noteAttachmentId}":          "write",
	"GET /notebooks/{notebookId}/note-attachments/{noteAttachmentId}":             "read",
	"PATCH /notebooks/{notebookId}/note-attachments/{noteAttachmentId}":           "write",
	"GET /notebooks/{notebookId}/note-comments":                                   "read",
	"POST /notebooks/{notebookId}/note-comments":                                  "write",
	"DELETE /notebooks/{notebookId}/note-comments/{noteCommentId}":                "write",
	"GET /notebooks/{notebookId}/note-comments/{noteCommentId}":                   "read",
	"PATCH /notebooks/{notebookId}/note-comments/{noteCommentId}":                 "write",
	"GET /notebooks/{notebookId}/note-drawings":                                   "read",
	"POST /notebooks/{notebookId}/note-drawings":                                  "write",
	"DELETE /notebooks/{notebookId}/note-drawings/{noteDrawingId}":                "write",
	"GET /notebooks/{notebookId}/note-drawings/{noteDrawingId}":                   "read",
	"PATCH /notebooks/{notebookId}/note-drawings/{noteDrawingId}":                 "write",
	"GET /notebooks/{notebookId}/note-fields":                                     "read",
	"POST /notebooks/{notebookId}/note-fields":                                    "write",
	"DELETE /notebooks/{notebookId}/note-fields/{noteFieldId}":                    "write",
	"GET /notebooks/{notebookId}/note-fields/{noteFieldId}":                       "read",
	"PATCH /notebooks/{notebookId}/note-fields/{noteFieldId}":                     "write",
	"GET /notebooks/{notebookId}/note-files":                                      "read",
	"POST /notebooks/{notebookId}/note-files":                                     "write",
	"DELETE /notebooks/{notebookId}/note-files/{noteFileId}":                      "write",
	"GET /notebooks/{notebookId}/note-files/{noteFileId}":                         "read",
	"POST /notebooks/{notebookId}/note-moves":                                     "write",
	"GET /notebooks/{notebookId}/note-templates":                                  "read",
	"POST /notebooks/{notebookId}/note-templates":                                 "write",
	"DELETE /notebooks/{notebookId}/note-templates/{noteTemplateId}":              "write",
	"GET /notebooks/{notebookId}/note-templates/{noteTemplateId}":                 "read",
	"PATCH /notebooks/{notebookId}/note-templates/{noteTemplateId}":               "write",
	"POST /notebooks/{notebookId}/note-templates/{noteTemplateId}/notes":          "write",
	"GET /notebooks/{notebookId}/note-threads":                                    "read",
	"POST /notebooks/{notebookId}/note-threads":                                   "write",
	"DELETE /notebooks/{notebookId}/note-threads/{noteThreadId}":                  "write",
	"GET /notebooks/{notebookId}/note-threads/{noteThreadId}":                     "read",
	"PATCH /notebooks/{notebookId}/note-threads/{noteThreadId}":                   "write",
	"GET /notebooks/{notebookId}/notebook-themes":                                 "whole",
	"POST /notebooks/{notebookId}/notebook-themes":                                "whole",
	"DELETE /notebooks/{notebookId}/notebook-themes/{notebookThemeId}":            "whole",
	"GET /notebooks/{notebookId}/notebook-themes/{notebookThemeId}":               "whole",
	"PATCH /notebooks/{notebookId}/notebook-themes/{notebookThemeId}":             "whole",
	"GET /notebooks/{notebookId}/notes":                                           "read",
	"POST /notebooks/{notebookId}/notes":                                          "write",
	"DELETE /notebooks/{notebookId}/notes/{noteId}":                               "write",
	"GET /notebooks/{notebookId}/notes/{noteId}":                                  "read",
	"PATCH /notebooks/{notebookId}/notes/{noteId}":                                "write",
	"POST /notebooks/{notebookId}/notes/{noteId}/attachments":                     "write",
	"POST /notebooks/{notebookId}/notes/{noteId}/duplicate":                       "write",
	"POST /notebooks/{notebookId}/notes/{noteId}/linked-images":                   "none",
	"POST /notebooks/{notebookId}/notes/{noteId}/text":                            "write",
	"GET /notebooks/{notebookId}/notes/{noteId}/versions":                         "read",
	"GET /notebooks/{notebookId}/people":                                          "read",
	"GET /notebooks/{notebookId}/private-subnotebooks":                            "none",
	"GET /notebooks/{notebookId}/saved-searches":                                  "whole",
	"POST /notebooks/{notebookId}/saved-searches":                                 "whole",
	"DELETE /notebooks/{notebookId}/saved-searches/{savedSearchId}":               "whole",
	"GET /notebooks/{notebookId}/saved-searches/{savedSearchId}":                  "whole",
	"PATCH /notebooks/{notebookId}/saved-searches/{savedSearchId}":                "whole",
	"GET /notebooks/{notebookId}/subnotebooks":                                    "read",
	"POST /notebooks/{notebookId}/subnotebooks":                                   "write",
	"DELETE /notebooks/{notebookId}/subnotebooks/{subnotebookId}":                 "write",
	"GET /notebooks/{notebookId}/subnotebooks/{subnotebookId}":                    "read",
	"PATCH /notebooks/{notebookId}/subnotebooks/{subnotebookId}":                  "write",
	"GET /notebooks/{notebookId}/subnotebooks/{subnotebookId}/activity":           "none",
	"GET /notebooks/{notebookId}/subnotebooks/{subnotebookId}/guests":             "none",
	"DELETE /notebooks/{notebookId}/subnotebooks/{subnotebookId}/guests/{userId}": "none",
	"PUT /notebooks/{notebookId}/subnotebooks/{subnotebookId}/guests/{userId}":    "none",
	"GET /notebooks/{notebookId}/subnotebooks/{subnotebookId}/invites":            "none",
	"POST /notebooks/{notebookId}/subnotebooks/{subnotebookId}/invites":           "none",
	"PUT /notebooks/{notebookId}/subnotebooks/{subnotebookId}/notebook":           "none",
	"PUT /notebooks/{notebookId}/subnotebooks/{subnotebookId}/owner":              "none",
	"GET /notebooks/{notebookId}/subnotebooks/{subnotebookId}/people":             "none",
	"DELETE /notebooks/{notebookId}/subnotebooks/{subnotebookId}/people/{userId}": "none",
	"PUT /notebooks/{notebookId}/subnotebooks/{subnotebookId}/people/{userId}":    "none",
	"GET /notebooks/{notebookId}/subnotebooks/{subnotebookId}/private":            "none",
	"PUT /notebooks/{notebookId}/subnotebooks/{subnotebookId}/private":            "none",
	"GET /notebooks/{notebookId}/sync/bootstrap":                                  "none",
	"GET /notebooks/{notebookId}/sync/changes":                                    "none",
	"POST /notebooks/{notebookId}/sync/held":                                      "none",
	"POST /notebooks/{notebookId}/sync/push":                                      "none",
	"POST /notebooks/{notebookId}/tag-changes":                                    "write",
	"GET /notebooks/{notebookId}/tags":                                            "read",
	"GET /notebooks/{notebookId}/theme-use":                                       "none",
	"GET /notebooks/{notebookId}/trash":                                           "read",
	"GET /notebooks/{notebookId}/untidy":                                          "none",
	"GET /me/agent-runs":                                                          "none",
	"POST /me/agent-runs/{runId}/undo":                                            "none",
	"POST /me/agent-runs/{runId}/undo-since":                                      "none",
	"GET /me/bots":                                                                "none",
	"POST /me/bots":                                                               "none",
	"PATCH /me/bots/{botId}":                                                      "none",
	"DELETE /me/bots/{botId}":                                                     "none",
	"PUT /me/bots/{botId}/avatar":                                                 "none",
	"DELETE /me/bots/{botId}/avatar":                                              "none",
	"POST /me/bots/{botId}/tokens":                                                "none",
	"DELETE /me/bots/{botId}/tokens/{tokenId}":                                    "none",
	"GET /me/rules":                                                         "none",
	"POST /me/rules":                                                        "none",
	"POST /me/rules/preview":                                                "none",
	"PATCH /me/rules/{ruleId}":                                              "none",
	"DELETE /me/rules/{ruleId}":                                             "none",
	"GET /notebooks/{notebookId}/export":                                    "read",
	"POST /notebooks/{notebookId}/imports":                                  "none",
	"POST /notebooks/{notebookId}/imports/{importId}":                       "none",
	"DELETE /notebooks/{notebookId}/imports/{importId}":                     "none",
	"POST /notebooks/{notebookId}/imports/{importId}/look":                  "none",
	"POST /notebooks/{notebookId}/imports/{importId}/undo":                  "none",
	"POST /notebooks/{notebookId}/notes/{noteId}/merge":                     "none",
	"POST /notebooks/{notebookId}/notes/{noteId}/split":                     "none",
	"POST /notebooks/{notebookId}/notes/{noteId}/versions":                  "write",
	"PATCH /notebooks/{notebookId}/notes/{noteId}/versions/{noteVersionId}": "write",
	"POST /admin/exports":                                                   "none",
	"POST /mcp":                                                             "read", // each tool is asked for again, as a request of its own
	"GET /openapi.json":                                                     "none",
}

type bearer struct{ secret string }

func (b bearer) RoundTrip(r *http.Request) (*http.Response, error) {
	r.Header.Set("Authorization", "Bearer "+b.secret)
	return http.DefaultTransport.RoundTrip(r)
}

// agent is a client that comes with a token.
func (s *testServer) agent(t *testing.T, secret string) *client {
	return &client{t: t, http: &http.Client{Transport: bearer{secret}}, base: s.URL + "/api/v1"}
}

// token makes one of c's and returns a client that comes with it.
func (s *testServer) token(t *testing.T, c *client, write bool, places ...map[string]any) *client {
	t.Helper()
	body := map[string]any{"name": "Script", "canWrite": write}
	if len(places) > 0 {
		body["places"] = places
	} else {
		body["allNotebooks"] = true
	}
	resp, made := c.do("POST", "/me/tokens", body)
	if resp.StatusCode != 201 {
		t.Fatalf("token = %d %v", resp.StatusCode, made)
	}
	return s.agent(t, made["secret"].(string))
}

func at(notebook, place string) map[string]any {
	if places.Is(place) {
		return map[string]any{"notebookId": notebook, "place": place}
	}
	return map[string]any{"notebookId": notebook, "place": places.Subnotebook, "subnotebookId": place}
}

// bot makes one of c's that reaches some places and returns its ID and a client that comes
// with a token of its.
func (s *testServer) bot(t *testing.T, c *client, name string, places ...map[string]any) (string, *client) {
	t.Helper()
	resp, made := c.do("POST", "/me/bots", map[string]any{"name": name})
	if resp.StatusCode != 201 {
		t.Fatalf("bot = %d %v", resp.StatusCode, made)
	}
	id := made["id"].(string)
	if len(places) > 0 {
		if resp, out := c.do("PATCH", "/me/bots/"+id, map[string]any{"places": places}); resp.StatusCode != 200 {
			t.Fatalf("its places = %d %v", resp.StatusCode, out)
		}
	}
	resp, token := c.do("POST", "/me/bots/"+id+"/tokens", map[string]any{"name": "Its token", "canWrite": true})
	if resp.StatusCode != 201 {
		t.Fatalf("its token = %d %v", resp.StatusCode, token)
	}
	return id, s.agent(t, token["secret"].(string))
}

// What a token may do is written down for every endpoint, and is so.
func TestWhatTokensMayDo(t *testing.T) {
	w := newTokenWorld(t, dbtest.Open(t))
	sub := w.owner.subnotebook(w.ws, "Given")
	given := w.s.token(t, w.owner, true, at(w.ws, sub))
	all := map[string]*client{"writes": w.s.agent(t, w.changer), "reads": w.s.agent(t, w.reader), "for a place": given}
	var spec struct {
		Paths map[string]map[string]json.RawMessage `json:"paths"`
	}
	if err := json.Unmarshal(openAPI, &spec); err != nil {
		t.Fatal(err)
	}
	known := maps.Clone(tokenRoutes)
	for path, methods := range spec.Paths {
		for method := range methods {
			method = strings.ToUpper(method)
			if method == "PARAMETERS" {
				continue
			}
			route := method + " " + path
			may, ok := known[route]
			delete(known, route)
			for who, c := range all {
				at := strings.ReplaceAll(path, "{notebookId}", w.ws)
				for strings.Contains(at, "{") {
					i, j := strings.Index(at, "{"), strings.Index(at, "}")
					at = at[:i] + "none-such" + at[j+1:]
				}
				resp, raw := c.request(method, at, nil)
				open := !strings.Contains(string(raw), "token_not_allowed")
				want := may == "read" || may == "write" && who != "reads" || may == "whole" && (who == "writes" || who == "reads" && method == "GET")
				if ok && open != want {
					t.Errorf("a token that %s, %s: %d %s", who, route, resp.StatusCode, raw)
				}
				if !ok && who == "writes" {
					t.Errorf("%s is not in tokenRoutes: may a token do that? It is open: %v", route, open)
				}
			}
		}
	}
	for route := range known {
		t.Errorf("%s is in tokenRoutes and is no more", route)
	}
}

// agents are a person's token and bot that reach one subnotebook, in a notebook where the
// person sees more: private and open subnotebooks, their Unfiled, and what belongs to the
// notebook itself.
func newAgents(t *testing.T, d *db.DB) (*secrets, map[string]string) {
	t.Helper()
	b := newSecrets(t, d)
	given := b.fill(b.author, "Givenword", "Givenword", b.author.subnotebook(b.ws, "Givenword"))
	open := b.fill(b.author, "Cobaltwren", "Cobaltwren", b.author.subnotebook(b.ws, "Cobaltwren"))
	folder := b.author.make(b.ws, "folders", map[string]any{"name": "Umberfinch"})
	code, up := b.s.uploadFile(t, b.author, "/notebooks/"+b.ws+"/file-uploads", map[string]string{"folder_id": folder}, "Umberfinch.txt", "Umberfinch")
	if code != 201 {
		t.Fatalf("upload = %d %v", code, up)
	}
	shared := map[string]string{"folder": folder, "file": named(up["file"], "id"), "file_version": named(up["version"], "id"),
		"note_template": b.author.make(b.ws, "note-templates", map[string]any{"name": "Umberfinch", "tags": []string{"umberfinch"}})}
	b.list = append(b.list, secret{name: "a subnotebook it was not given", word: "Cobaltwren", rows: open},
		secret{name: "what is the notebook's own", word: "Umberfinch", rows: shared})
	for i := range b.list {
		b.list[i].seen = nil
	}
	b.subnotebook = maps.Clone(b.subnotebook)
	b.subnotebook["note_template"] = shared["note_template"]
	b.open = given
	_, bot := b.s.bot(t, b.author, "Robin", at(b.ws, given["subnotebook"]))
	b.people = map[string]*client{"token": b.s.token(t, b.author, true, at(b.ws, given["subnotebook"])), "bot": bot}
	return b, given
}

// A token for one place, and a bot with one ticked, learn nothing of the rest of what their
// person sees, by any endpoint.
func TestAnAgentReachesWhatItWasGiven(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		b, given := newAgents(t, d)
		b.askEverything(t, b.author.userID(), 200)
		for who, c := range b.people {
			row := "/notebooks/" + b.ws + "/notes/" + given["note"]
			if code, got := b.ask(c, "GET", row, nil); code != 200 || !strings.Contains(got, "Givenword") {
				t.Errorf("%s reads what it was given: %d %s", who, code, got)
			}
			if code, got := b.ask(c, "PATCH", row, map[string]any{"title": "Changed"}); code != 200 {
				t.Errorf("%s changes it: %d %s", who, code, got)
			}
			for what, no := range map[string]struct {
				method, path string
				body         any
			}{
				"makes a subnotebook":  {"POST", "/subnotebooks", map[string]any{"name": "Mine"}},
				"makes one in Unfiled": {"POST", "/notes", map[string]any{"title": "Mine"}},
				"moves it to Unfiled":  {"POST", "/note-moves", map[string]any{"note_ids": []string{given["note"]}}},
				"makes a template":     {"POST", "/note-templates", map[string]any{"name": "Mine"}},
				"makes a daily note":   {"PUT", "/daily-notes/2026-12-24", nil},
				"daily by its day":     {"POST", "/notes", map[string]any{"day": "2026-12-24"}},
			} {
				if code, got := b.ask(c, no.method, "/notebooks/"+b.ws+no.path, no.body); code != 403 {
					t.Errorf("%s %s: %d %s", who, what, code, got)
				}
			}
		}
	})
}

// A token goes no further than its person: what they lose, it loses at once.
func TestATokenLosesWhatItsPersonDoes(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		b := newSecrets(t, d)
		person := b.people["member who edits"]
		sub, note := b.subnotebook["subnotebook"], "/notebooks/"+b.ws+"/notes/"+b.subnotebook["note"]
		_, one := b.s.bot(t, person, "One", at(b.ws, sub))
		_, whole := b.s.bot(t, person, "Whole", at(b.ws, "all"))
		agents := []*client{b.s.token(t, person, true), b.s.token(t, person, true, at(b.ws, sub)), one, whole}
		check := func(when string, read, write int) {
			t.Helper()
			for i, c := range agents {
				if resp, raw := c.request("GET", note, nil); resp.StatusCode != read {
					t.Errorf("%s, token %d reads: %d %s", when, i, resp.StatusCode, raw)
				}
				if resp, raw := c.request("PATCH", note, map[string]any{"icon": ""}); resp.StatusCode != write {
					t.Errorf("%s, token %d writes: %d %s", when, i, resp.StatusCode, raw)
				}
			}
		}
		people := "/notebooks/" + b.ws + "/subnotebooks/" + sub + "/people/" + person.userID()
		check("with an editor's", 200, 200)
		b.author.do("PUT", people, map[string]string{"role": "reader"})
		check("with a reader's", 200, 403)
		b.author.do("DELETE", people, nil)
		check("with none", 404, 404)
		// Nor does a token get a place its person does not see.
		if resp, out := person.do("POST", "/me/tokens", map[string]any{"name": "No", "canWrite": false, "places": []any{at(b.ws, sub)}}); resp.StatusCode != 404 {
			t.Errorf("a token for a place out of sight = %d %v", resp.StatusCode, out)
		}
	})
}
