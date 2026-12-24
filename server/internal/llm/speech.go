package llm

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"strings"
	"time"
	"unicode"
)

const (
	// hearIn is how long a recording may take. A small computer needs about as long as the
	// recording is, and one can be an hour.
	hearIn = 75 * time.Minute
	// maxHeard is how much text a recording may become, in bytes. An hour is about 60,000.
	maxHeard = 1 << 20
)

// Sound is a recording.
type Sound struct {
	// Ending is what its file name ends in, such as webm: many servers go by it.
	Ending, Mime string
	Size         int64
	Bytes        io.Reader
}

// Hear turns speech into text, by the common transcriptions API. It is sent as it is read,
// and nothing of what it was called goes along.
func (c *Client) Hear(ctx context.Context, at Place, s Sound) (string, error) {
	ctx, cancel := context.WithTimeoutCause(ctx, hearIn, errSilent)
	defer cancel()
	// What goes around the sound, with the sound left out: so its length is known before.
	var around bytes.Buffer
	form := multipart.NewWriter(&around)
	_ = form.WriteField("model", at.Model)
	_ = form.WriteField("response_format", "json")
	head := textproto.MIMEHeader{}
	head.Set("Content-Disposition", fmt.Sprintf(`form-data; name="file"; filename="recording.%s"`, s.Ending))
	head.Set("Content-Type", s.Mime)
	if _, err := form.CreatePart(head); err != nil {
		return "", err
	}
	before := bytes.Clone(around.Bytes())
	around.Reset()
	if err := form.Close(); err != nil {
		return "", err
	}
	body := io.MultiReader(bytes.NewReader(before), io.LimitReader(s.Bytes, s.Size), &around)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, at.Address+"/audio/transcriptions", body)
	if err != nil {
		return "", &Error{Refused: true, Message: "The address can't be used."}
	}
	req.ContentLength = int64(len(before)) + s.Size + int64(around.Len())
	req.Header.Set("Content-Type", form.FormDataContentType())
	res, err := c.send(ctx, at, req)
	if err != nil {
		return "", asSpeech(err)
	}
	defer func() { _ = res.Body.Close() }()
	var said struct {
		Text *string `json:"text"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, maxHeard)).Decode(&said); err != nil || said.Text == nil {
		if ctx.Err() != nil {
			return "", asSpeech(failed(ctx, ctx.Err()))
		}
		return "", &Error{Refused: true, Message: "It answered, but not with text. Is there a server at that address that turns speech into text?"}
	}
	return onlyText(*said.Text), nil
}

// asSpeech has an error speak of the server it is about.
func asSpeech(err error) error {
	var e *Error
	if !errors.As(err, &e) {
		return err
	}
	out := *e
	out.Message = strings.ReplaceAll(out.Message, "he language model", "he speech server")
	out.Message = strings.ReplaceAll(out.Message, "no language model at", "no speech server at")
	return &out
}

// onlyText is text without what is no letter, space or new line.
func onlyText(s string) string {
	return strings.TrimSpace(strings.Map(func(r rune) rune {
		switch {
		case r == '\n':
			return r
		case r == '\t':
			return ' '
		case unicode.IsControl(r), r == unicode.ReplacementChar, r >= 0x202a && r <= 0x202e, r >= 0x2066 && r <= 0x2069:
			return -1
		}
		return r
	}, strings.ToValidUTF8(s, "")))
}
