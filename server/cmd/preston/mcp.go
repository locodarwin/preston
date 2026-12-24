package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/google/uuid"
	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/locodarwin/preston/server/internal/backup"
	"github.com/locodarwin/preston/server/internal/config"
	"github.com/locodarwin/preston/server/internal/mcptools"
)

const mcpUsage = `Usage: preston mcp --server <address> [--token-file <file>]
       preston mcp --data-dir <folder> [--token-file <file>]

Gives an agent Preston's tools over MCP, on standard input and output: the notes of a
Preston server, or those the desktop app keeps in a folder on this computer, whether
the app is open or not. Either way it needs an API token, made in Settings, API tokens,
and does no more than that token may. The token is read from the file, or taken from
PRESTON_TOKEN. PRESTON_SERVER and PRESTON_TOKEN_FILE do as the flags.

`

// mcpServe is "preston mcp".
func mcpServe(args []string, in io.Reader, out io.Writer) error {
	fs := flag.NewFlagSet("mcp", flag.ContinueOnError)
	fs.Usage = func() {
		_, _ = fmt.Fprint(fs.Output(), mcpUsage)
		fs.PrintDefaults()
	}
	server := fs.String("server", os.Getenv("PRESTON_SERVER"), "a server's address, such as https://notes.example.com")
	dir := fs.String("data-dir", "", "the folder the desktop app keeps its notes in, instead of a server")
	tokenFile := fs.String("token-file", os.Getenv("PRESTON_TOKEN_FILE"), "a file that holds the API token")
	if err := fs.Parse(args); err != nil {
		return err
	}
	token, err := readToken(*tokenFile)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	o := mcptools.Options{Server: strings.TrimRight(*server, "/"), Token: token, Run: uuid.NewString()}
	if *dir != "" {
		f, err := openFolder(*dir)
		if err != nil {
			return err
		}
		defer f.close()
		o.Server, o.HTTP = "http://folder.invalid", &http.Client{Transport: f, Timeout: 2 * time.Minute}
	} else {
		u, err := url.Parse(o.Server)
		if err != nil || u.Host == "" || u.Scheme != "http" && u.Scheme != "https" {
			return errors.New("give the server's address with --server, such as https://notes.example.com, or a folder with --data-dir")
		}
		if ip := net.ParseIP(u.Hostname()); u.Scheme == "http" && u.Hostname() != "localhost" && !ip.IsLoopback() {
			_, _ = fmt.Fprintln(os.Stderr, "preston: the address is plain http, so the token can be read on the way there")
		}
	}
	return mcptools.Server(o).Run(ctx, &mcp.IOTransport{Reader: io.NopCloser(in), Writer: keepOpen{out}})
}

type keepOpen struct{ io.Writer }

func (keepOpen) Close() error { return nil }

func readToken(file string) (string, error) {
	token := os.Getenv("PRESTON_TOKEN")
	if file != "" {
		f, err := os.Open(file)
		if err != nil {
			return "", err
		}
		defer func() { _ = f.Close() }()
		if token, err = bufio.NewReader(io.LimitReader(f, 4096)).ReadString('\n'); err != nil && !errors.Is(err, io.EOF) {
			return "", err
		}
	}
	if token = strings.TrimSpace(token); token == "" {
		return "", errors.New("give an API token, in a file with --token-file or in PRESTON_TOKEN; Settings, API tokens makes one")
	}
	return token, nil
}

// addressFile is where a Preston that keeps its notes on this computer writes the address
// it answers at, for "preston mcp --data-dir". It is only good while the folder is locked.
const addressFile = "preston.address"

// folder sends requests to the Preston that works in a data folder: the desktop app's while
// that is open, and else one started for them, which ends soon after the last so that the
// app finds the folder free.
type folder struct {
	dir string
	mu  sync.Mutex
	// ours is the one started here, while it runs.
	ours *exec.Cmd
	pipe io.Closer
	at   string
	idle *time.Timer
	busy int
}

// folderIdle is how long the one started here waits for more to do. serve waits longer
// than this for the folder (waitForFolder).
const folderIdle = 5 * time.Second

func openFolder(dir string) (*folder, error) {
	for _, d := range []string{dir, filepath.Join(dir, "data")} {
		if _, err := os.Stat(filepath.Join(d, "preston.db")); err == nil {
			d, err = filepath.Abs(d)
			return &folder{dir: d}, err
		}
	}
	return nil, fmt.Errorf("%s holds no notes of Preston's: there is no preston.db in it", dir)
}

func (f *folder) RoundTrip(r *http.Request) (*http.Response, error) {
	at, err := f.enter(r.Context())
	if err != nil {
		return nil, err
	}
	defer f.leave()
	u, err := url.Parse(at)
	if err != nil {
		return nil, err
	}
	to := r.Clone(r.Context())
	to.URL.Scheme, to.URL.Host, to.Host = u.Scheme, u.Host, u.Host
	resp, err := http.DefaultTransport.RoundTrip(to)
	if err != nil {
		// If it was the one started here, the next request starts another.
		f.close()
		return nil, err
	}
	// Read here, so that the one started for it isn't gone before the answer is.
	defer func() { _ = resp.Body.Close() }()
	body, err := io.ReadAll(resp.Body)
	resp.Body = io.NopCloser(strings.NewReader(string(body)))
	return resp, err
}

// enter gives the address of the Preston that has the folder, starting one if none has.
func (f *folder) enter(ctx context.Context) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for try := 0; f.ours == nil; try++ {
		unlock, err := backup.Lock(f.dir)
		if err == nil {
			unlock()
			if err := f.start(ctx); err != nil {
				return "", err
			}
			break
		}
		if !errors.Is(err, backup.ErrLocked) {
			return "", err
		}
		if at, err := os.ReadFile(filepath.Join(f.dir, addressFile)); err == nil && len(at) > 0 {
			return string(at), nil
		}
		// It may be starting.
		if try == 50 {
			return "", errors.New("a Preston server is using this folder: give its address with --server instead")
		}
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-time.After(200 * time.Millisecond):
		}
	}
	if f.idle != nil {
		f.idle.Stop()
	}
	f.busy++
	return f.at, nil
}

func (f *folder) leave() {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.busy = max(0, f.busy-1); f.busy == 0 && f.ours != nil {
		if f.idle != nil {
			f.idle.Stop()
		}
		f.idle = time.AfterFunc(folderIdle, func() {
			f.mu.Lock()
			defer f.mu.Unlock()
			if f.busy == 0 {
				f.stop()
			}
		})
	}
}

func (f *folder) close() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.stop()
}

// stop ends the one started here, as the app does its own, and waits until it has.
func (f *folder) stop() {
	if f.ours == nil {
		return
	}
	_ = f.pipe.Close()
	_ = f.ours.Wait()
	f.ours = nil
}

// start starts Preston in the folder as the desktop app does.
func (f *folder) start(ctx context.Context) error {
	me, err := os.Executable()
	if err != nil {
		return err
	}
	ln, err := (&net.ListenConfig{}).Listen(ctx, "tcp", "127.0.0.1:0")
	if err != nil {
		return err
	}
	listen := ln.Addr().String()
	_ = ln.Close()
	key := rand.Text() + rand.Text()
	cmd := exec.Command(me, "serve") //nolint:noctx // it outlives the request that starts it
	settings := config.Env()
	cmd.Env = slices.DeleteFunc(os.Environ(), func(v string) bool {
		name, _, _ := strings.Cut(v, "=")
		return slices.ContainsFunc(settings, func(s string) bool { return strings.EqualFold(s, name) }) || strings.HasPrefix(name, "PRESTON_TOKEN")
	})
	cmd.Env = append(cmd.Env, "PRESTON_LOCAL=on", "PRESTON_LOCAL_KEY="+key, "PRESTON_EXIT_WITH_STDIN=on",
		"PRESTON_LISTEN="+listen, "PRESTON_BASE_URL=http://"+listen, "PRESTON_DATA_DIR="+f.dir, "PRESTON_LOG_FORMAT=text", "PRESTON_LOG_LEVEL=warn")
	cmd.Stderr = os.Stderr
	if f.pipe, err = cmd.StdinPipe(); err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	f.ours, f.at = cmd, "http://"+listen
	sum := sha256.Sum256([]byte(key))
	proof := base64.RawURLEncoding.EncodeToString(sum[:])
	for range 300 {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, f.at+"/healthz", nil)
		if err != nil {
			break
		}
		if resp, err := http.DefaultClient.Do(req); err == nil {
			_ = resp.Body.Close()
			if resp.Header.Get("X-Preston-Local-Proof") == proof {
				return nil
			}
			break // something else has the port
		}
		if ctx.Err() != nil {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	f.stop()
	return errors.New("could not open the folder; what went wrong is on standard error")
}

// waitForFolder takes the data folder. The desktop app's waits a little if it is taken:
// an agent's "preston mcp" may be about to let go of it.
func waitForFolder(cfg config.Config) (func(), error) {
	for start := time.Now(); ; time.Sleep(200 * time.Millisecond) {
		unlock, err := backup.Lock(cfg.DataDir)
		if !errors.Is(err, backup.ErrLocked) || cfg.Local != "on" || time.Since(start) > 4*folderIdle {
			return unlock, err
		}
	}
}
