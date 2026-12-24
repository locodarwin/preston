// Package llm speaks to a language model that whoever runs Preston has somewhere: a
// program on their own computer or network, or a service. It is reached by the chat
// completions and embeddings API that most of them speak.
//
// Only the address that was set is ever reached. A redirect is not followed, and what a
// model says is only text here: nothing in it is fetched or done.
package llm

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"
)

// Place is a model and where it is.
type Place struct {
	// Address is where the API begins, such as http://192.168.1.20:11434/v1.
	Address string
	Model   string
	// Key is sent along, if there is one.
	Key string
}

// Set is whether there is one.
func (p Place) Set() bool { return p.Address != "" && p.Model != "" }

// Host is the computer it is on, for people to read.
func (p Place) Host() string {
	u, err := url.Parse(p.Address)
	if err != nil {
		return ""
	}
	return u.Hostname()
}

// CleanAddress is an address as it is kept, or why it can't be one. One without a path is
// taken to have the usual one, /v1.
func CleanAddress(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", nil
	}
	if !strings.Contains(raw, "://") {
		raw = "http://" + raw
	}
	u, err := url.Parse(raw)
	switch {
	case err != nil || u.Hostname() == "" || len(raw) > 500:
		return "", errors.New("it is not an address, such as http://192.168.1.20:11434/v1")
	case u.Scheme != "http" && u.Scheme != "https":
		return "", errors.New("it must begin with http:// or https://")
	case u.User != nil:
		return "", errors.New("it can't have a name or password in it. Put a key in its own field")
	case u.RawQuery != "" || u.Fragment != "":
		return "", errors.New("it can't have a ? or # in it")
	}
	u.Path = strings.TrimRight(u.Path, "/")
	for _, end := range []string{"/chat/completions", "/embeddings", "/audio/transcriptions"} {
		u.Path = strings.TrimSuffix(u.Path, end)
	}
	if u.Path == "" {
		u.Path = "/v1"
	}
	return u.String(), nil
}

const (
	// connectIn is how long the address has to answer at all.
	connectIn = 5 * time.Second
	// firstIn is how long a model has until its first word. One on a small computer is
	// loaded first, and reads what it was sent.
	firstIn = 3 * time.Minute
	// nextIn is how long it may be silent after that.
	nextIn = time.Minute
	// embedIn is how long a batch of embeddings may take.
	embedIn = 2 * time.Minute
	// maxAnswer is how much a model may write, in bytes.
	maxAnswer = 64 << 10
	// maxEmbedding is how much an answer with embeddings may be, in bytes.
	maxEmbedding = 32 << 20
	// MaxDims is the longest vector taken.
	MaxDims = 8192
)

// Error is something that went wrong at the address, in words for people. It may repeat what
// the address answered, so it is shown to who asked and never logged.
type Error struct {
	Message string
	// Refused says the address was reached and would not do what was asked, so that
	// asking again right away is of no use.
	Refused bool
	status  int
}

func (e *Error) Error() string { return e.Message }

// Client asks models.
type Client struct {
	http *http.Client
	// first and next are firstIn and nextIn, but in tests.
	first, next time.Duration
}

// New makes a client.
func New() *Client {
	return &Client{
		first: firstIn, next: nextIn,
		http: &http.Client{
			Transport: &http.Transport{
				// The address that was set, and no other on the way.
				Proxy:                  nil,
				DialContext:            (&net.Dialer{Timeout: connectIn}).DialContext,
				TLSHandshakeTimeout:    connectIn,
				MaxIdleConns:           4,
				IdleConnTimeout:        30 * time.Second,
				MaxResponseHeaderBytes: 64 << 10,
			},
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
}

// Message is one of what a model is given to read.
type Message struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

// Chat has a model answer, and hands over the words as they come. An error from say ends it.
func (c *Client) Chat(ctx context.Context, at Place, messages []Message, maxTokens int, say func(string) error) error {
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	silent := time.AfterFunc(c.first, func() { cancel(errSilent) })
	defer silent.Stop()
	asks := map[string]any{"model": at.Model, "messages": messages, "stream": true, "max_tokens": maxTokens, "temperature": 0.2}
	res, err := c.post(ctx, at, "/chat/completions", asks)
	if e := (*Error)(nil); errors.As(err, &e) && e.status == http.StatusBadRequest {
		// Some models take neither, and refuse the whole of it.
		delete(asks, "max_tokens")
		delete(asks, "temperature")
		res, err = c.post(ctx, at, "/chat/completions", asks)
	}
	if err != nil {
		return err
	}
	defer func() { _ = res.Body.Close() }()
	var answer chatAnswer
	if !strings.HasPrefix(res.Header.Get("Content-Type"), "text/event-stream") {
		// One that does not stream says it all at once.
		if err := json.NewDecoder(io.LimitReader(res.Body, maxEmbedding)).Decode(&answer); err != nil {
			return failed(ctx, err)
		}
		return say(clip(answer.words(), maxAnswer))
	}
	left := maxAnswer
	lines := bufio.NewScanner(io.LimitReader(res.Body, maxEmbedding))
	lines.Buffer(nil, 1<<20)
	for lines.Scan() {
		silent.Reset(c.next)
		data, ok := strings.CutPrefix(lines.Text(), "data:")
		if !ok {
			continue
		}
		if data = strings.TrimSpace(data); data == "[DONE]" {
			return nil
		}
		answer = chatAnswer{}
		if json.Unmarshal([]byte(data), &answer) != nil {
			continue
		}
		if answer.Error != nil {
			return refusal(res.StatusCode, []byte(data))
		}
		words := clip(answer.words(), left)
		if words == "" {
			continue
		}
		left -= len(words)
		if err := say(words); err != nil {
			return err
		}
		if left <= 0 {
			return nil
		}
	}
	if err := lines.Err(); err != nil {
		return failed(ctx, err)
	}
	// Some end without saying so.
	return ctx.Err()
}

type chatAnswer struct {
	Choices []struct {
		Delta   struct{ Content string } `json:"delta"`
		Message struct{ Content string } `json:"message"`
	} `json:"choices"`
	Error json.RawMessage `json:"error"`
}

func (a chatAnswer) words() string {
	if len(a.Choices) == 0 {
		return ""
	}
	return a.Choices[0].Delta.Content + a.Choices[0].Message.Content
}

// Embed is what each of some texts means, as vectors of one length.
func (c *Client) Embed(ctx context.Context, at Place, texts []string) ([][]float32, error) {
	ctx, cancel := context.WithTimeoutCause(ctx, embedIn, errSilent)
	defer cancel()
	res, err := c.post(ctx, at, "/embeddings", map[string]any{"model": at.Model, "input": texts})
	if err != nil {
		return nil, err
	}
	defer func() { _ = res.Body.Close() }()
	var answer struct {
		Data []struct {
			Index     int       `json:"index"`
			Embedding []float32 `json:"embedding"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, maxEmbedding)).Decode(&answer); err != nil {
		return nil, failed(ctx, err)
	}
	out := make([][]float32, len(texts))
	for _, d := range answer.Data {
		if d.Index >= 0 && d.Index < len(out) && usable(d.Embedding) {
			out[d.Index] = d.Embedding
		}
	}
	for _, v := range out {
		if v == nil || len(v) != len(out[0]) {
			return nil, &Error{Refused: true, Message: "It answered, but not with what texts mean. Is " + at.Model + " a model for embeddings?"}
		}
	}
	return out, nil
}

// usable is whether a vector is one that can be compared.
func usable(v []float32) bool {
	if len(v) == 0 || len(v) > MaxDims {
		return false
	}
	var sum float64
	for _, x := range v {
		sum += float64(x) * float64(x)
	}
	return sum > 0 && !math.IsNaN(sum) && !math.IsInf(sum, 0)
}

func (c *Client) post(ctx context.Context, at Place, path string, body any) (*http.Response, error) {
	raw, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, at.Address+path, bytes.NewReader(raw))
	if err != nil {
		return nil, &Error{Refused: true, Message: "The address can't be used."}
	}
	req.Header.Set("Content-Type", "application/json")
	return c.send(ctx, at, req)
}

func (c *Client) send(ctx context.Context, at Place, req *http.Request) (*http.Response, error) {
	req.Header.Set("User-Agent", "Preston")
	if at.Key != "" {
		req.Header.Set("Authorization", "Bearer "+at.Key)
	}
	res, err := c.http.Do(req) //nolint:gosec // The address is the admin's own to choose.
	if err != nil {
		return nil, failed(ctx, err)
	}
	if res.StatusCode != http.StatusOK {
		defer func() { _ = res.Body.Close() }()
		said, _ := io.ReadAll(io.LimitReader(res.Body, 8<<10))
		return nil, refusal(res.StatusCode, said)
	}
	return res, nil
}

var errSilent = errors.New("no answer in time")

// failed is what to say of a connection that failed, or that ended before its time. Who
// stopped it themselves gets their own error back.
func failed(ctx context.Context, err error) error {
	switch {
	case errors.Is(context.Cause(ctx), errSilent):
		return &Error{Message: "The language model took too long to answer."}
	case ctx.Err() != nil:
		return ctx.Err()
	}
	var dns *net.DNSError
	var op *net.OpError
	switch {
	case errors.As(err, &dns):
		return &Error{Message: "The language model's address was not found."}
	case errors.As(err, &op) && op.Op == "dial":
		return &Error{Message: "The language model can't be reached just now."}
	}
	return &Error{Message: "The connection to the language model broke off."}
}

// refusal is what to say of an answer that is an error, with the reason it gave.
func refusal(status int, said []byte) error {
	why := reason(said)
	switch {
	case status == http.StatusUnauthorized || status == http.StatusForbidden:
		return &Error{Refused: true, Message: "The language model's address wants another key."}
	case status == http.StatusTooManyRequests:
		return &Error{Message: "The language model has too much to do just now."}
	case status >= 300 && status < 400:
		return &Error{Refused: true, Message: "The language model's address leads to another one. The admin has to set that one instead."}
	case status == http.StatusNotFound && why == "":
		return &Error{Refused: true, Message: "There is no language model at that address. It often ends in /v1."}
	case why != "":
		return &Error{Refused: status < 500, status: status, Message: "The language model answered: " + why}
	}
	return &Error{Refused: status < 500, status: status, Message: fmt.Sprintf("The language model answered with an error (%d).", status)}
}

// reason is the message in an answer that is an error: {"error": {"message": ...}}, or
// {"error": "..."}.
func reason(said []byte) string {
	var with struct {
		Error json.RawMessage `json:"error"`
	}
	if json.Unmarshal(said, &with) != nil {
		return ""
	}
	var inside struct {
		Message string `json:"message"`
	}
	var words string
	if json.Unmarshal(with.Error, &inside) == nil {
		words = inside.Message
	} else {
		_ = json.Unmarshal(with.Error, &words)
	}
	return clip(strings.Join(strings.Fields(words), " "), 200)
}

// clip is the start of a text, n bytes of it at most, ending with a whole character.
func clip(s string, n int) string {
	if len(s) <= n {
		return s
	}
	for n > 0 && !utf8.RuneStart(s[n]) {
		n--
	}
	return s[:n]
}
