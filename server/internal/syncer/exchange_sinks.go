package syncer

import (
	"archive/zip"
	"errors"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"
)

// ZipSink writes an export as a zip.
type ZipSink struct{ z *zip.Writer }

// NewZipSink writes a zip to w.
func NewZipSink(w io.Writer) *ZipSink { return &ZipSink{zip.NewWriter(w)} }

// packed are the kinds of file that packing makes no smaller.
var packed = map[string]bool{".png": true, ".jpg": true, ".jpeg": true, ".gif": true, ".webp": true, ".avif": true, ".heic": true, ".zip": true,
	".gz": true, ".7z": true, ".docx": true, ".xlsx": true, ".pptx": true, ".odt": true, ".mp3": true, ".m4a": true, ".ogg": true, ".mp4": true,
	".webm": true, ".mov": true}

// Create begins a file in the zip.
func (s *ZipSink) Create(name string, at time.Time) (io.Writer, error) {
	h := &zip.FileHeader{Name: name, Method: zip.Deflate, Modified: at}
	if packed[strings.ToLower(path.Ext(name))] {
		h.Method = zip.Store
	}
	return s.z.CreateHeader(h)
}

// Close ends the zip.
func (s *ZipSink) Close() error { return s.z.Close() }

// DirSink writes an export as files in a folder.
type DirSink struct {
	root *os.Root
	open *os.File
	at   time.Time
	name string
}

// NewDirSink writes into a folder that is there.
func NewDirSink(dir string) (*DirSink, error) {
	root, err := os.OpenRoot(dir)
	return &DirSink{root: root}, err
}

// Create begins a file in the folder.
func (s *DirSink) Create(name string, at time.Time) (io.Writer, error) {
	if err := s.end(); err != nil {
		return nil, err
	}
	name = filepath.FromSlash(name)
	if err := s.root.MkdirAll(filepath.Dir(name), 0o750); err != nil {
		return nil, err
	}
	f, err := s.root.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o640)
	if err != nil {
		return nil, err
	}
	s.open, s.at, s.name = f, at, name
	return f, nil
}

func (s *DirSink) end() error {
	if s.open == nil {
		return nil
	}
	f := s.open
	s.open = nil
	if err := errors.Join(f.Sync(), f.Close()); err != nil {
		return err
	}
	if !s.at.IsZero() {
		_ = s.root.Chtimes(s.name, s.at, s.at) // some shares keep times of their own
	}
	return nil
}

// Close ends the last file.
func (s *DirSink) Close() error { return errors.Join(s.end(), s.root.Close()) }
