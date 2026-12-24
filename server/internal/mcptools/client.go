// Package mcptools gives an agent Preston's notes as tools over MCP. Each tool is a few
// requests to the REST API with the agent's own token, so that whatever a token may not
// do or see there, no tool does or shows.
package mcptools

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"

	"github.com/google/uuid"
)

// maxAnswer is the most that is read of one answer of the API.
const maxAnswer = 64 << 20

// Options say which Preston the tools work with.
type Options struct {
	// Server is its address, and Token the API token to come with.
	Server, Token string
	// HTTP carries the requests: over the network, or within this process.
	HTTP *http.Client
	// Run names what is done with these tools, so that it is undone as one. Empty, what
	// is done within a few minutes is.
	Run string
}

type client struct {
	Options
	mu sync.Mutex
	// where is the notebook of each note seen so far.
	where map[string]string
}

// refused is the API's refusal, in its own words.
type refused struct {
	status  int
	code    string
	message string
}

func (e *refused) Error() string { return e.message }

func isMissing(err error) bool {
	var r *refused
	return errors.As(err, &r) && r.status == http.StatusNotFound
}

// ask makes one request and reads its answer into out. It returns the answer's ETag.
func (c *client) ask(ctx context.Context, method, path string, body, out any, headers ...string) (string, error) {
	var r io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return "", err
		}
		r = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(c.Server, "/")+"/api/v1"+path, r)
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	req.Header.Set("Content-Type", "application/json")
	if c.Run != "" {
		req.Header.Set("Preston-Run", c.Run)
	}
	for i := 0; i+1 < len(headers); i += 2 {
		if headers[i+1] != "" {
			req.Header.Set(headers[i], headers[i+1])
		}
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return "", fmt.Errorf("could not reach Preston: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxAnswer))
	if err != nil {
		return "", err
	}
	if resp.StatusCode >= 400 {
		var e struct{ Error, Message string }
		if json.Unmarshal(raw, &e) != nil || e.Message == "" {
			e.Message = "Preston answered " + resp.Status + "."
		}
		return "", &refused{resp.StatusCode, e.Error, e.Message}
	}
	if out == nil || len(raw) == 0 {
		return resp.Header.Get("ETag"), nil
	}
	return resp.Header.Get("ETag"), json.Unmarshal(raw, out)
}

func (c *client) get(ctx context.Context, path string, out any) error {
	_, err := c.ask(ctx, http.MethodGet, path, nil, out)
	return err
}

type row = map[string]any

func str(r row, name string) string { s, _ := r[name].(string); return s }

// rows are all the live rows of a collection that a query picks.
func (c *client) rows(ctx context.Context, notebook, collection string, q url.Values) ([]row, error) {
	if q == nil {
		q = url.Values{}
	}
	q.Set("limit", "500")
	var all []row
	for {
		var page struct {
			Items []row
			Next  string
		}
		if err := c.get(ctx, in(notebook, collection)+"?"+q.Encode(), &page); err != nil {
			return nil, err
		}
		all = append(all, page.Items...)
		if page.Next == "" {
			return all, nil
		}
		q.Set("after", page.Next)
	}
}

// in is a path in a notebook.
func in(notebook string, parts ...string) string {
	out := "/notebooks/" + url.PathEscape(notebook)
	for _, p := range parts {
		out += "/" + url.PathEscape(p)
	}
	return out
}

type notebook struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	IsPersonal bool   `json:"isPersonal"`
	Role       string `json:"role"`
}

func (c *client) notebooks(ctx context.Context) ([]notebook, error) {
	var out []notebook
	return out, c.get(ctx, "/notebooks", &out)
}

// notebook finds one by its name or ID; with nothing given, the only one there is.
func (c *client) notebook(ctx context.Context, given string) (notebook, error) {
	list, err := c.notebooks(ctx)
	if err != nil {
		return notebook{}, err
	}
	given = strings.TrimSpace(given)
	if given == "" && len(list) == 1 {
		return list[0], nil
	}
	return pick(list, given, "notebook", func(n notebook) (string, string) { return n.ID, n.Name })
}

// pick is the one thing of a list that goes by an ID or a name, or says why there is none.
func pick[T any](list []T, given, what string, of func(T) (id, name string)) (T, error) {
	var none T
	var found []T
	names := make([]string, 0, len(list))
	for _, x := range list {
		id, name := of(x)
		if id == given {
			return x, nil
		}
		if given != "" && strings.EqualFold(name, given) {
			found = append(found, x)
		}
		names = append(names, fmt.Sprintf("%q (%s)", name, id))
	}
	if len(found) == 1 {
		return found[0], nil
	}
	const most = 30
	if len(names) > most {
		names = append(names[:most], "and more")
	}
	there := "There is none."
	if len(names) > 0 {
		there = "There are: " + strings.Join(names, ", ") + "."
	}
	switch {
	case given == "":
		return none, fmt.Errorf("say which %s. %s", what, there)
	case len(found) > 1:
		return none, fmt.Errorf("more than one %s is called %q; give the ID. %s", what, given, there)
	}
	return none, fmt.Errorf("no %s is called %q. %s", what, given, there)
}

// note finds a note by its ID in whichever notebook it is, and its ETag.
func (c *client) note(ctx context.Context, id string) (notebookID string, r row, etag string, err error) {
	id = strings.TrimSpace(id)
	if id == "" {
		return "", nil, "", errors.New("give the note's ID; find_notes has it")
	}
	c.mu.Lock()
	known := c.where[id]
	c.mu.Unlock()
	try := []string{known}
	if known == "" {
		list, err := c.notebooks(ctx)
		if err != nil {
			return "", nil, "", err
		}
		try = nil
		for _, n := range list {
			try = append(try, n.ID)
		}
	}
	for _, nb := range try {
		etag, err = c.ask(ctx, http.MethodGet, in(nb, "notes", id), nil, &r)
		if err == nil {
			c.seen(nb, id)
			return nb, r, etag, nil
		}
		if !isMissing(err) {
			return "", nil, "", err
		}
	}
	return "", nil, "", errors.New("no such note")
}

func (c *client) seen(notebookID, noteID string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.where[noteID] = notebookID
}

// once is a key that makes a request safe to send again.
func once() string { return uuid.NewString() }
