// Package exchange is what lies around Preston's export and import (syncer/exchange.go):
// the files that people send to be imported, kept until they are, what an import needs to
// be taken back, and the export that the server makes by itself.
package exchange

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/files"
	"github.com/locodarwin/preston/server/internal/syncer"
)

const (
	// waits is how long a file sent to be imported is kept while it isn't.
	waits = 24 * time.Hour
	// undone is how long an import can be taken back: as long as the trash keeps what
	// goes there.
	undone = syncer.TrashDays * 24 * time.Hour
	// readyFor is how long one that was read stays ready, so that looking at it in
	// another way does not read it again.
	readyFor = 5 * time.Minute
)

// MaxImport is the most bytes one file to import may have.
const MaxImport = 16 << 30

var errNoImport = apperr.New(apperr.NotFound, "This import is no longer here. Choose the file again.")

// Imports are the files people sent to be imported, and the imports made of them.
type Imports struct {
	dir   string
	s     *syncer.Service
	files *files.Store
	log   *slog.Logger
	// turn is whose import is read or made: one at a time, since each may take much
	// memory.
	turn chan struct{}
	mu   sync.Mutex
	last *ready
}

// ready is an import that was read, with its file open.
type ready struct {
	id   string
	at   time.Time
	file *os.File
	in   *syncer.ImportFile
}

// about is what is kept beside a file: whose it is, and for where.
type about struct {
	User     string           `json:"user"`
	Notebook string           `json:"notebook"`
	At       time.Time        `json:"at"`
	Did      *syncer.Imported `json:"did,omitempty"`
}

// NewImports keeps them in dir.
func NewImports(dir string, s *syncer.Service, store *files.Store, log *slog.Logger) (*Imports, error) {
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return nil, err
	}
	return &Imports{dir: dir, s: s, files: store, log: log, turn: make(chan struct{}, 1)}, nil
}

func (m *Imports) zip(id string) string  { return filepath.Join(m.dir, id+".zip") }
func (m *Imports) note(id string) string { return filepath.Join(m.dir, id+".json") }

func (m *Imports) take(ctx context.Context) (done func(), err error) {
	select {
	case m.turn <- struct{}{}:
		return func() { <-m.turn }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// Start keeps a file that someone sent, and says what an import of it would make.
func (m *Imports) Start(ctx context.Context, userID, notebookID string, r io.Reader, into syncer.ImportInto) (id string, look *syncer.ImportLook, err error) {
	id = uuid.NewString()
	defer func() {
		if err != nil {
			m.forget(id)
		}
	}()
	if err := m.save(id, userID, r); err != nil {
		return "", nil, err
	}
	if err := m.write(id, about{User: userID, Notebook: notebookID, At: time.Now().UTC()}); err != nil {
		return "", nil, err
	}
	look, err = m.Look(ctx, userID, notebookID, id, into)
	return id, look, err
}

func (m *Imports) save(id, userID string, r io.Reader) error {
	hold, err := m.files.Hold(userID, -1)
	if err != nil {
		return err
	}
	defer hold.Release()
	f, err := os.OpenFile(m.zip(id), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	n, err := io.Copy(hold.Writer(f), io.LimitReader(r, MaxImport+1))
	if err = errors.Join(err, f.Close()); err != nil {
		return err
	}
	if n > MaxImport {
		return apperr.New(apperr.Invalid, "This file is too large to import.")
	}
	return nil
}

func (m *Imports) write(id string, a about) error {
	raw, err := json.Marshal(a)
	if err != nil {
		return err
	}
	return os.WriteFile(m.note(id), raw, 0o600)
}

// of is what is kept of an import, for whoever it is of alone.
func (m *Imports) of(userID, notebookID, id string) (*about, error) {
	if uuid.Validate(id) != nil || len(id) != 36 {
		return nil, errNoImport
	}
	raw, err := os.ReadFile(m.note(strings.ToLower(id)))
	if errors.Is(err, os.ErrNotExist) {
		return nil, errNoImport
	}
	if err != nil {
		return nil, err
	}
	var a about
	if err := json.Unmarshal(raw, &a); err != nil {
		return nil, err
	}
	if a.User != userID || a.Notebook != notebookID {
		return nil, errNoImport
	}
	return &a, nil
}

// open reads an import's file, or has it from the last time. The caller has the turn.
func (m *Imports) open(ctx context.Context, id string) (*syncer.ImportFile, error) {
	m.mu.Lock()
	last := m.last
	m.mu.Unlock()
	if last != nil && last.id == id {
		last.at = time.Now()
		return last.in, nil
	}
	m.close("")
	f, err := os.Open(m.zip(id))
	if errors.Is(err, os.ErrNotExist) {
		return nil, errNoImport
	}
	if err != nil {
		return nil, err
	}
	info, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, err
	}
	in, err := syncer.OpenImport(ctx, f, info.Size())
	if err != nil {
		_ = f.Close()
		return nil, err
	}
	m.mu.Lock()
	m.last = &ready{id: id, at: time.Now(), file: f, in: in}
	m.mu.Unlock()
	time.AfterFunc(readyFor, m.tire)
	return in, nil
}

// tire lets go of what was read a while ago.
func (m *Imports) tire() {
	select {
	case m.turn <- struct{}{}:
		defer func() { <-m.turn }()
	default:
		time.AfterFunc(readyFor, m.tire) // someone is at it
		return
	}
	m.mu.Lock()
	last := m.last
	m.mu.Unlock()
	if last == nil {
		return
	}
	if left := readyFor - time.Since(last.at); left > 0 {
		time.AfterFunc(left+time.Second, m.tire)
		return
	}
	m.close("")
}

// close lets go of what was read last, if it is of id or id is empty.
func (m *Imports) close(id string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.last != nil && (id == "" || m.last.id == id) {
		_ = m.last.file.Close()
		m.last = nil
	}
}

func (m *Imports) forget(id string) {
	m.close(id)
	for _, name := range []string{m.zip(id), m.note(id)} {
		if err := os.Remove(name); err != nil && !errors.Is(err, os.ErrNotExist) {
			m.log.Warn("remove an import's file", "err", err)
		}
	}
}

// Look says what an import would make.
func (m *Imports) Look(ctx context.Context, userID, notebookID, id string, into syncer.ImportInto) (*syncer.ImportLook, error) {
	if a, err := m.of(userID, notebookID, id); err != nil {
		return nil, err
	} else if a.Did != nil {
		return nil, errNoImport
	}
	done, err := m.take(ctx)
	if err != nil {
		return nil, err
	}
	defer done()
	in, err := m.open(ctx, id)
	if err != nil {
		return nil, err
	}
	return m.s.LookAtImport(ctx, userID, notebookID, in, into)
}

// Make makes an import. Asked again, as after a connection that broke off, it says what it
// did.
func (m *Imports) Make(ctx context.Context, userID, notebookID, id string, into syncer.ImportInto) (*syncer.Imported, error) {
	done, err := m.take(ctx)
	if err != nil {
		return nil, err
	}
	defer done()
	a, err := m.of(userID, notebookID, id)
	if err != nil {
		return nil, err
	}
	if a.Did != nil {
		return a.Did, nil
	}
	in, err := m.open(ctx, id)
	if err != nil {
		return nil, err
	}
	// It is made whole once it has begun, whoever is still there to hear of it.
	ctx = context.WithoutCancel(ctx)
	if a.Did, err = m.s.Import(ctx, userID, notebookID, in, into, m.files); err != nil {
		return nil, err
	}
	a.At = time.Now().UTC()
	if err := m.write(id, *a); err != nil {
		m.log.Error("keep what an import did: it can't be undone", "err", err)
	}
	m.close(id)
	if err := os.Remove(m.zip(id)); err != nil {
		m.log.Warn("remove an import's file", "err", err)
	}
	return a.Did, nil
}

// Undo takes an import back.
func (m *Imports) Undo(ctx context.Context, userID, notebookID, id string) error {
	done, err := m.take(ctx)
	if err != nil {
		return err
	}
	defer done()
	a, err := m.of(userID, notebookID, id)
	if err != nil {
		return err
	}
	if a.Did == nil {
		return errNoImport
	}
	if err := m.s.UndoImport(ctx, userID, a.Did); err != nil {
		return err
	}
	m.forget(id)
	return nil
}

// Drop lets go of a file that is not to be imported after all.
func (m *Imports) Drop(ctx context.Context, userID, notebookID, id string) error {
	done, err := m.take(ctx)
	if err != nil {
		return err
	}
	defer done()
	if a, err := m.of(userID, notebookID, id); err != nil {
		return err
	} else if a.Did == nil {
		m.forget(id)
	}
	return nil
}

// Sweep removes the files nobody imported, and what can no longer be taken back.
func (m *Imports) Sweep(now time.Time) error {
	list, err := os.ReadDir(m.dir)
	if err != nil {
		return err
	}
	for _, e := range list {
		id, end, _ := strings.Cut(e.Name(), ".")
		info, err := e.Info()
		if err != nil || uuid.Validate(id) != nil {
			continue
		}
		most := waits
		if end == "json" {
			if _, err := os.Stat(m.zip(id)); errors.Is(err, os.ErrNotExist) {
				most = undone
			}
		}
		if now.Sub(info.ModTime()) > most {
			m.forget(id)
		}
	}
	return nil
}
