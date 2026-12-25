// Package speech has a server that whoever runs Preston has somewhere turn speech into text:
// a program on their own computer or network, or a service. It is reached by the common
// transcriptions API.
//
// Only the address that was set is ever reached, a redirect is not followed, and what it
// says is only text here.
package speech

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"
)

// Place is a server and the model it is to use.
type Place struct {
	// Address is where the API begins, such as http://192.168.1.20:8000/v1.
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
		return "", errors.New("it is not an address, such as http://192.168.1.20:8000/v1")
	case u.Scheme != "http" && u.Scheme != "https":
		return "", errors.New("it must begin with http:// or https://")
	case u.User != nil:
		return "", errors.New("it can't have a name or password in it. Put a key in its own field")
	case u.RawQuery != "" || u.Fragment != "":
		return "", errors.New("it can't have a ? or # in it")
	}
	u.Path = strings.TrimRight(u.Path, "/")
	u.Path = strings.TrimSuffix(u.Path, "/audio/transcriptions")
	if u.Path == "" {
		u.Path = "/v1"
	}
	return u.String(), nil
}

// connectIn is how long the address has to answer at all.
const connectIn = 5 * time.Second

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

// Client asks the server.
type Client struct{ http *http.Client }

// New makes a client.
func New() *Client {
	return &Client{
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
		return &Error{Message: "The speech server took too long to answer."}
	case ctx.Err() != nil:
		return ctx.Err()
	}
	var dns *net.DNSError
	var op *net.OpError
	switch {
	case errors.As(err, &dns):
		return &Error{Message: "The speech server's address was not found."}
	case errors.As(err, &op) && op.Op == "dial":
		return &Error{Message: "The speech server can't be reached just now."}
	}
	return &Error{Message: "The connection to the speech server broke off."}
}

// refusal is what to say of an answer that is an error, with the reason it gave.
func refusal(status int, said []byte) error {
	why := reason(said)
	switch {
	case status == http.StatusUnauthorized || status == http.StatusForbidden:
		return &Error{Refused: true, Message: "The speech server's address wants another key."}
	case status == http.StatusTooManyRequests:
		return &Error{Message: "The speech server has too much to do just now."}
	case status >= 300 && status < 400:
		return &Error{Refused: true, Message: "The speech server's address leads to another one. The admin has to set that one instead."}
	case status == http.StatusNotFound && why == "":
		return &Error{Refused: true, Message: "There is no speech server at that address. It often ends in /v1."}
	case why != "":
		return &Error{Refused: status < 500, status: status, Message: "The speech server answered: " + why}
	}
	return &Error{Refused: status < 500, status: status, Message: fmt.Sprintf("The speech server answered with an error (%d).", status)}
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
