package asking

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"io"
	"os"
	"strings"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/speech"
)

// Files are the kept files, by their keys.
type Files interface {
	Open(key string) (*os.File, error)
}

// hearable are the kinds of file that servers for speech take, by what a name ends in.
var hearable = map[string]string{
	"webm": "audio/webm", "m4a": "audio/mp4", "mp4": "audio/mp4", "ogg": "audio/ogg", "oga": "audio/ogg", "opus": "audio/ogg",
	"mp3": "audio/mpeg", "mpga": "audio/mpeg", "wav": "audio/wav", "flac": "audio/flac",
}

// endingOf is what the name of a sound should end in, or "" when it isn't one that is taken.
func endingOf(name, mime string) string {
	mime, _, _ = strings.Cut(strings.ToLower(mime), ";")
	for _, end := range []string{"webm", "m4a", "ogg", "mp3", "wav", "flac"} {
		if hearable[end] == strings.TrimSpace(mime) {
			return end
		}
	}
	if at := strings.LastIndexByte(name, '.'); at >= 0 {
		if end := strings.ToLower(name[at+1:]); hearable[end] != "" {
			return end
		}
	}
	return ""
}

// Hear is what is said in a sound that is a file of a note, as the server for speech hears
// it. Whoever asks sees the note, and it may be sent. The note is not changed.
func (s *Service) Hear(ctx context.Context, userID, notebookID, attachmentID string) (string, error) {
	p, err := s.place(ctx)
	if err != nil {
		return "", err
	}
	if !p.Set() || s.cfg.Files == nil {
		return "", errOff
	}
	row, err := s.sync.Get(ctx, userID, notebookID, "note_attachment", attachmentID)
	if err != nil {
		return "", err
	}
	field := func(name string) string { v, _ := row.Fields[name].(string); return v }
	may, err := s.sync.MaySend(ctx, userID, notebookID, field("note_id"), p.Host())
	if err != nil {
		return "", err
	}
	if !may {
		return "", apperr.New(apperr.Forbidden, "Sending is not turned on for this note. Settings, Voice to text, says where it is.")
	}
	ending := endingOf(field("filename"), field("mime"))
	if ending == "" {
		return "", apperr.New(apperr.Invalid, "This is not a kind of sound that can be turned into text.")
	}
	if !s.often.Allow(userID) {
		return "", apperr.New(apperr.TooMany, "You have sent a lot in a short time. Wait a minute and try again.")
	}
	done, ok := s.busy.take(userID)
	if !ok {
		return "", apperr.New(apperr.TooMany, "There is enough to turn into text right now. Try again in a moment.")
	}
	defer done()
	f, err := s.cfg.Files.Open(field("storage_key"))
	if err != nil {
		return "", err
	}
	defer func() { _ = f.Close() }()
	is, err := f.Stat()
	if err != nil {
		return "", err
	}
	text, err := s.ears.Hear(ctx, p, speech.Sound{Ending: ending, Mime: hearable[ending], Size: is.Size(), Bytes: f})
	if err != nil {
		if ctx.Err() == nil {
			// What it said may have words of the recording in it, and is only for who asked.
			s.log.Warn("the speech server did not turn a recording into text")
		}
		if said := (*speech.Error)(nil); errors.As(err, &said) {
			return "", apperr.New(apperr.Unavailable, "%s", said.Message)
		}
		return "", err
	}
	if text == "" {
		return "", apperr.New(apperr.Invalid, "No words were heard in it.")
	}
	return text, nil
}

// quiet is a second of silence as a WAV file, to try a server with.
func quiet() speech.Sound {
	const rate, samples = 16000, 16000
	var b bytes.Buffer
	put := func(parts ...any) {
		for _, x := range parts {
			_ = binary.Write(&b, binary.LittleEndian, x)
		}
	}
	put([]byte("RIFF"), uint32(36+samples*2), []byte("WAVEfmt "), uint32(16), uint16(1), uint16(1), uint32(rate), uint32(rate*2), uint16(2), uint16(16), []byte("data"), uint32(samples*2))
	b.Write(make([]byte, samples*2))
	return speech.Sound{Ending: "wav", Mime: "audio/wav", Size: int64(b.Len()), Bytes: io.Reader(&b)}
}
