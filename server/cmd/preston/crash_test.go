package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math/rand/v2"
	"mime/multipart"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/config"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/mail"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/syncer"
	"github.com/locodarwin/preston/server/internal/ydoc"
)

// serveKey, in the environment, makes this test's own program the server:
// one that can be killed.
const serveKey = "PRESTON_TEST_SERVE"

// commandKey makes it the preston command instead, with its own arguments.
const commandKey = "PRESTON_TEST_COMMAND"

const localKey = "a-key-of-the-tests-that-is-long-enough"

func TestMain(m *testing.M) {
	args := []string{"serve"}
	if os.Getenv(commandKey) != "" {
		args = os.Args[1:]
	}
	if os.Getenv(serveKey) != "" || os.Getenv(commandKey) != "" {
		if err := run(args); err != nil {
			fmt.Fprintln(os.Stderr, "preston:", err)
			os.Exit(1)
		}
		os.Exit(0)
	}
	os.Exit(m.Run())
}

// killable is a server in a process of its own, on a data directory that
// outlives it, for one person with several devices.
type killable struct {
	t           *testing.T
	dir         string
	url         string // the database's, or "" for SQLite in dir
	shared      bool   // a server for several people, on SQLite too
	addr        string
	cmd         *exec.Cmd
	ended       chan struct{} // closed once cmd has
	logs        string        // what it says goes to this file
	client      *http.Client
	notebook    string
	subnotebook string
}

func newKillable(t *testing.T, dir string) *killable {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	k := &killable{t: t, dir: dir, addr: ln.Addr().String(), logs: filepath.Join(t.TempDir(), "log")}
	_ = ln.Close()
	t.Cleanup(k.kill)
	return k
}

// start starts the server and waits until it answers, or returns why it
// stopped.
func (k *killable) start() error {
	k.t.Helper()
	logs, err := os.Create(k.logs)
	if err != nil {
		return err
	}
	defer func() { _ = logs.Close() }()
	k.cmd = exec.Command(os.Args[0])
	k.cmd.Env = append(k.settings(), serveKey+"=1")
	if k.local() {
		k.cmd.Env = append(k.cmd.Env, "PRESTON_LOCAL=on", "PRESTON_LOCAL_KEY="+localKey)
	}
	k.cmd.Stderr = logs
	if err := k.cmd.Start(); err != nil {
		return err
	}
	ended := make(chan struct{})
	k.ended = ended
	go func(c *exec.Cmd) {
		_ = c.Wait()
		close(ended)
	}(k.cmd)
	if k.client == nil {
		jar, _ := cookiejar.New(nil)
		k.client = &http.Client{Jar: jar, Timeout: 60 * time.Second, Transport: &http.Transport{MaxIdleConnsPerHost: 16}}
	}
	for range 600 {
		select {
		case <-ended:
			k.cmd = nil
			return fmt.Errorf("the server stopped:\n%s", k.said())
		case <-time.After(50 * time.Millisecond):
		}
		if resp, err := k.client.Get("http://" + k.addr + "/healthz"); err == nil {
			_ = resp.Body.Close()
			return nil
		}
	}
	return errors.New("the server did not answer in time\n" + k.said())
}

// settings are the environment the server and the commands run in.
func (k *killable) settings() []string {
	return append(os.Environ(), "PRESTON_LISTEN="+k.addr, "PRESTON_BASE_URL=http://"+k.addr, "PRESTON_DATA_DIR="+k.dir,
		"PRESTON_DATABASE_URL="+k.url, "PRESTON_CONFIG=", "PRESTON_LOG_LEVEL=info", "GOMAXPROCS=2")
}

// command runs preston with args on the server's data, and returns what it
// printed.
func (k *killable) command(args ...string) (string, error) {
	c := exec.Command(os.Args[0], args...)
	c.Env = append(k.settings(), commandKey+"=1")
	var said bytes.Buffer
	c.Stderr = &said
	out, err := c.Output()
	if err != nil {
		return string(out), fmt.Errorf("preston %s: %w\n%s", strings.Join(args, " "), err, said.String())
	}
	return string(out), nil
}

// said is what the server has logged since it started.
func (k *killable) said() string {
	raw, _ := os.ReadFile(k.logs)
	return string(raw)
}

// kill ends the server at once, wherever it is: no signal it could answer.
func (k *killable) kill() {
	if k.cmd == nil {
		return
	}
	_ = k.cmd.Process.Kill()
	<-k.ended
	k.cmd = nil
}

// call sends a request and reads a JSON answer into out. An error means no
// whole answer came.
func (k *killable) call(client *http.Client, method, path, kind string, body io.Reader, out any) (*http.Response, []byte, error) {
	req, err := http.NewRequest(method, "http://"+k.addr+"/api/v1"+path, body)
	if err != nil {
		return nil, nil, err
	}
	req.Header.Set("Origin", "http://"+k.addr)
	if kind != "" {
		req.Header.Set("Content-Type", kind)
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(resp.Body)
	if err == nil && out != nil && resp.StatusCode < 300 {
		err = json.Unmarshal(raw, out)
	}
	return resp, raw, err
}

func (k *killable) push(client *http.Client, ops []map[string]any) (*http.Response, []syncer.Result, error) {
	raw, _ := json.Marshal(map[string]any{"schema": syncer.Schema, "ops": ops})
	var out struct{ Results []syncer.Result }
	resp, body, err := k.call(client, "POST", "/notebooks/"+k.notebook+"/sync/push", "application/json", bytes.NewReader(raw), &out)
	if err == nil && resp.StatusCode != 200 {
		out.Results = []syncer.Result{{Message: string(body)}}
	}
	return resp, out.Results, err
}

var ticks struct {
	sync.Mutex
	n int
}

// makeOp is one edit, as a device writes it down.
func makeOp(device, entity, id string, fields map[string]any) map[string]any {
	ticks.Lock()
	defer ticks.Unlock()
	ticks.n++
	return map[string]any{"opId": uuid.NewString(), "entity": entity, "id": id, "fields": fields,
		"hlc": fmt.Sprintf("%013d-%04x-%s", time.Now().UnixMilli(), ticks.n&0xffff, device)}
}

// kept is a file a device was told is uploaded.
type kept struct{ file, version, text string }

// device is one that writes on a note of its own and in one that all share.
// It keeps what it wrote until it is answered, and pulls what others did.
type device struct {
	k       *killable
	name    string
	client  uint64
	note    string
	outbox  [][]map[string]any // batches not answered yet, oldest first
	n       int
	seq     int64
	epoch   string
	replica map[string]map[string]any // the rows, by entity and ID
	clocks  map[string]map[string]string

	// What it was told is kept.
	title   string
	words   map[string][]string // by note
	files   []kept
	refused []string // answers that were neither yes nor "try again"
	putOff  int      // answers that said to try again
}

// signIn signs the window in with the key the server was started with.
func (k *killable) signIn(client *http.Client) (int, error) {
	resp, _, err := k.call(client, "GET", "/auth/local?key="+localKey, "", nil, nil)
	if err != nil {
		return 0, err
	}
	return resp.StatusCode, nil
}

// enter signs the person in: the desktop app's way, or, for a server on
// Postgres, which has no such mode, with a session made in its database.
func (k *killable) enter() error {
	if k.local() {
		_, err := k.signIn(k.client)
		return err
	}
	ctx := context.Background()
	d, err := db.Open(ctx, k.url)
	if err != nil {
		return err
	}
	defer func() { _ = d.Close() }()
	quiet := slog.New(slog.DiscardHandler)
	sender, err := mail.New("", "preston@example.org", quiet)
	if err != nil {
		return err
	}
	acc, err := newAccounts(config.Config{BaseURL: "http://" + k.addr, DataDir: k.dir, Local: "on"}, store.New(d), sender, quiet)
	if err != nil {
		return err
	}
	if err := acc.EnsureLocalOwner(ctx); err != nil {
		return err
	}
	in, err := acc.SignInLocal(ctx, accounts.Client{})
	if err != nil {
		return err
	}
	at, _ := url.Parse("http://" + k.addr)
	k.client.Jar.SetCookies(at, []*http.Cookie{{Name: "preston_session", Value: in.SessionToken, Path: "/"}})
	return nil
}

// local is whether the server runs as the desktop app's does.
func (k *killable) local() bool { return !k.shared && !strings.HasPrefix(k.url, "postgres") }

// setup makes a subnotebook with a shared note and n devices with one each.
func (k *killable) setup(n int) (string, []*device) {
	k.t.Helper()
	if err := k.enter(); err != nil {
		k.t.Fatal(err)
	}
	var notebooks []struct{ ID string }
	if _, raw, err := k.call(k.client, "GET", "/notebooks", "", nil, &notebooks); err != nil || len(notebooks) == 0 {
		k.t.Fatalf("notebooks: %v %s", err, raw)
	}
	k.notebook, k.subnotebook = notebooks[0].ID, uuid.NewString()
	var me struct{ ID string }
	if _, raw, err := k.call(k.client, "GET", "/me", "", nil, &me); err != nil || me.ID == "" {
		k.t.Fatalf("me: %v %s", err, raw)
	}
	note := func(title string) map[string]any {
		return map[string]any{"subnotebook_id": k.subnotebook, "unfiled_by": nil, "parent_id": nil, "created_by": me.ID, "title": title, "body": "", "sort_key": "a0", "deleted_at": nil}
	}
	shared := uuid.NewString()
	ops := []map[string]any{
		makeOp("setup", "subnotebook", k.subnotebook, map[string]any{"name": "Notes", "sort_key": "a0"}),
		makeOp("setup", "note", shared, note("Shared")),
	}
	var devices []*device
	for i := range n {
		d := &device{k: k, name: fmt.Sprintf("d%d", i), client: uint64(1000 * (i + 1)), note: uuid.NewString(), words: map[string][]string{}}
		ops = append(ops, makeOp("setup", "note", d.note, note("Mine")))
		devices = append(devices, d)
	}
	_, results, err := k.push(k.client, ops)
	if err != nil || slices.ContainsFunc(results, func(r syncer.Result) bool { return r.Status != "applied" }) {
		k.t.Fatalf("setup: %v %+v", err, results)
	}
	return shared, devices
}

// write puts the next few edits in the outbox.
func (d *device) write(shared string) {
	var batch []map[string]any
	for range 1 + rand.IntN(4) {
		d.n++
		if d.n%5 == 0 {
			batch = append(batch, makeOp(d.name, "note", d.note, map[string]any{"title": fmt.Sprintf("Title %d", d.n)}))
			continue
		}
		note := []string{d.note, shared}[d.n%2]
		word := fmt.Sprintf("%s-%d", d.name, d.n)
		u, err := ydoc.Replace(nil, ydoc.Parse(word), d.client+uint64(d.n))
		if err != nil {
			panic(err)
		}
		batch = append(batch, makeOp(d.name, "note_update", uuid.NewString(), map[string]any{
			"note_id": note, "data": base64.StdEncoding.EncodeToString(u), "deleted_at": nil}))
	}
	d.outbox = append(d.outbox, batch)
}

// send sends the oldest batch, and drops it once every edit was answered.
// It reports whether the server took it.
func (d *device) send(client *http.Client) bool {
	if len(d.outbox) == 0 {
		return true
	}
	batch := d.outbox[0]
	resp, results, err := d.k.push(client, batch)
	if err != nil {
		return false
	}
	if resp.StatusCode != 200 {
		if resp.StatusCode == http.StatusServiceUnavailable && resp.Header.Get("Retry-After") != "" {
			d.putOff++
		} else {
			d.refused = append(d.refused, fmt.Sprintf("%d %s", resp.StatusCode, results[0].Message))
		}
		return false
	}
	for i, r := range results {
		// A duplicate is one kept before its answer was cut off.
		if r.Status != "applied" && r.Status != "duplicate" {
			d.refused = append(d.refused, r.Status+" "+r.Message)
			continue
		}
		fields := batch[i]["fields"].(map[string]any)
		if t, ok := fields["title"].(string); ok {
			d.title = t
		} else {
			raw, _ := base64.StdEncoding.DecodeString(fields["data"].(string))
			doc, _ := ydoc.Read(raw)
			note := fields["note_id"].(string)
			d.words[note] = append(d.words[note], ydoc.Markdown(doc))
		}
	}
	d.outbox = d.outbox[1:]
	return true
}

// upload sends a file under an ID of the device's own, so that sending it
// again after no answer makes no second one.
func (d *device) upload(client *http.Client, f *kept) bool {
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	_ = form.WriteField("file_id", f.file)
	_ = form.WriteField("version_id", f.version)
	part, _ := form.CreateFormFile("file", f.version+".txt")
	_, _ = io.WriteString(part, f.text)
	_ = form.Close()
	resp, raw, err := d.k.call(client, "POST", "/notebooks/"+d.k.notebook+"/file-uploads", form.FormDataContentType(), &body, nil)
	switch {
	case err != nil:
		return false
	case resp.StatusCode == http.StatusCreated:
		d.files = append(d.files, *f)
		return true
	case resp.StatusCode == http.StatusServiceUnavailable || resp.StatusCode == http.StatusTooManyRequests:
		d.putOff++
	default:
		d.refused = append(d.refused, fmt.Sprintf("a file: %d %s", resp.StatusCode, raw))
	}
	return false
}

// newFile is a file of a few hundred KB to upload.
func newFile() *kept {
	id := uuid.NewString()
	return &kept{file: uuid.NewString(), version: id, text: strings.Repeat(id+"\n", 2000+rand.IntN(8000))}
}

// pull brings the device's copy up to date, as the app does: from where it
// was, or afresh when the server says so.
func (d *device) pull(client *http.Client) error {
	base := "/notebooks/" + d.k.notebook + "/sync/"
	schema := "schema=" + strconv.Itoa(syncer.Schema)
	if d.replica == nil {
		var snap syncer.Snapshot
		resp, raw, err := d.k.call(client, "GET", base+"bootstrap?"+schema, "", nil, &snap)
		if err != nil || resp.StatusCode != 200 {
			return fmt.Errorf("bootstrap: %v %s", err, raw)
		}
		d.seq, d.epoch, d.replica, d.clocks = snap.Seq, snap.Epoch, map[string]map[string]any{}, map[string]map[string]string{}
		for _, r := range snap.Rows {
			d.take(r.Entity, r.ID, r.Fields, r.Clocks)
		}
		return nil
	}
	for {
		var page syncer.Changes
		resp, raw, err := d.k.call(client, "GET", fmt.Sprintf("%schanges?after=%d&epoch=%s&%s", base, d.seq, d.epoch, schema), "", nil, &page)
		if err != nil || resp.StatusCode != 200 {
			return fmt.Errorf("pull after %d: %v %s", d.seq, err, raw)
		}
		for _, c := range page.Changes {
			d.take(c.Entity, c.ID, c.Fields, c.Clocks)
		}
		d.seq = page.Seq
		if !page.More {
			return nil
		}
	}
}

func (d *device) take(entity, id string, fields map[string]any, clocks map[string]string) {
	key := entity + " " + id
	if d.replica[key] == nil {
		d.replica[key], d.clocks[key] = map[string]any{}, map[string]string{}
	}
	for name, v := range fields {
		if clocks[name] >= d.clocks[key][name] {
			d.replica[key][name], d.clocks[key][name] = v, clocks[name]
		}
	}
}

// cutEntity takes a replica's key apart, if it is of that entity.
func cutEntity(key, entity string) (id string, ok bool) {
	return strings.CutPrefix(key, entity+" ")
}

// check looks for everything the devices were told is kept, on the running
// server; that each document reads, and says what its note does; that
// what each device has pulled is what the server has; and, with the server
// stopped, that the database itself is sound.
func (k *killable) check(devices []*device) {
	k.t.Helper()
	fresh := &device{k: k}
	if err := fresh.pull(k.client); err != nil {
		k.t.Fatal(err)
	}
	bodies := map[string]string{}
	updates := map[string][][]byte{}
	for key, fields := range fresh.replica {
		if _, ok := cutEntity(key, "note_update"); ok && fields["deleted_at"] == nil {
			raw, err := base64.StdEncoding.DecodeString(fields["data"].(string))
			if err != nil {
				k.t.Fatal(err)
			}
			updates[fields["note_id"].(string)] = append(updates[fields["note_id"].(string)], raw)
		}
	}
	for note, rows := range updates {
		doc, err := ydoc.Read(rows...)
		if err != nil {
			k.t.Fatalf("a document is broken: %v", err)
		}
		bodies[note] = ydoc.Markdown(doc)
		if body := fresh.replica["note "+note]["body"]; body != bodies[note] {
			k.t.Errorf("a note says %.60q and its document %.60q", body, bodies[note])
		}
	}
	words, uploads := 0, 0
	for _, d := range devices {
		for _, r := range d.refused {
			k.t.Errorf("%s was refused: %s", d.name, r)
		}
		for note, list := range d.words {
			have := map[string]bool{}
			for _, p := range strings.Split(bodies[note], "\n\n") {
				have[p] = true
			}
			for _, w := range list {
				words++
				if !have[w] {
					k.t.Errorf("%s was told %q is kept, and it is gone", d.name, w)
				}
			}
		}
		if got := fresh.replica["note "+d.note]["title"]; d.title != "" && got != d.title {
			k.t.Errorf("%s was told its title is %q, and it is %q", d.name, d.title, got)
		}
		for _, f := range d.files {
			uploads++
			resp, raw, err := k.call(k.client, "GET", "/notebooks/"+k.notebook+"/file-versions/"+f.version+"/file", "", nil, nil)
			if err != nil || resp.StatusCode != 200 || string(raw) != f.text {
				k.t.Errorf("a file %s was told is kept: %v, %d bytes of %d", d.name, err, len(raw), len(f.text))
			}
		}
		if d.replica == nil {
			continue
		}
		if err := d.pull(k.client); err != nil {
			k.t.Errorf("%s can't carry on: %v", d.name, err)
			continue
		}
		for key, fields := range fresh.replica {
			for name, v := range fields {
				if got := d.replica[key][name]; fields["deleted_at"] == nil && fmt.Sprint(got) != fmt.Sprint(v) {
					k.t.Errorf("%s has %.80v as the %s of %s, and the server %.80v", d.name, got, name, key, v)
				}
			}
		}
	}
	k.t.Logf("%d edits and %d files were told to be kept, and are", words, uploads)
	k.kill()
	if k.url == "" {
		k.checkDatabase(filepath.Join(k.dir, "preston.db"))
	}
	if err := k.start(); err != nil {
		k.t.Fatal(err)
	}
}

// checkDatabase has SQLite look through the whole file.
func (k *killable) checkDatabase(path string) {
	k.t.Helper()
	d, err := db.Open(context.Background(), "sqlite://"+path)
	if err != nil {
		k.t.Fatal(err)
	}
	defer func() { _ = d.Close() }()
	var says string
	if err := d.QueryRowContext(context.Background(), "PRAGMA integrity_check").Scan(&says); err != nil || says != "ok" {
		k.t.Errorf("the database is damaged: %s %v", says, err)
	}
	var orphans int
	if err := d.QueryRowContext(context.Background(), "SELECT COUNT(*) FROM pragma_foreign_key_check").Scan(&orphans); err != nil || orphans != 0 {
		k.t.Errorf("%d rows name others that are gone: %v", orphans, err)
	}
}

// busy has every device write, send and pull, and the first upload files
// too, until stop is called.
func (k *killable) busy(shared string, devices []*device) (stop func()) {
	client, done := k.client, make(chan struct{})
	var wg sync.WaitGroup
	for i, d := range devices {
		wg.Go(func() {
			file := newFile()
			for turn := 0; ; turn++ {
				select {
				case <-done:
					return
				default:
				}
				if len(d.outbox) == 0 {
					d.write(shared)
				}
				d.send(client)
				if turn%10 == 0 {
					_ = d.pull(client)
				}
				if i == 0 && turn%20 == 0 && d.upload(client, file) {
					file = newFile()
				}
			}
		})
	}
	return func() {
		close(done)
		wg.Wait()
	}
}

// drain sends everything the devices hold. The server is up.
func (k *killable) drain(devices []*device) {
	k.t.Helper()
	for _, d := range devices {
		for tries := 0; len(d.outbox) > 0; tries++ {
			if !d.send(k.client) && tries > 20 {
				k.t.Fatalf("%s can't send what it kept: %v\n%s", d.name, d.refused, k.said())
			}
		}
	}
}

// The server is killed over and over, wherever it is, while devices write
// and upload. Whatever was answered is there afterward, no document is
// broken, and the devices send what was not answered and carry on from where
// they were.
func TestAKilledServerKeepsWhatItAnswered(t *testing.T) {
	rounds := 4
	if n, err := strconv.Atoi(os.Getenv("PRESTON_TEST_KILLS")); err == nil {
		rounds = n
	}
	k := newKillable(t, t.TempDir())
	if err := k.start(); err != nil {
		t.Fatal(err)
	}
	shared, devices := k.setup(4)
	unanswered := 0
	for round := range rounds {
		stop := k.busy(shared, devices)
		time.Sleep(time.Duration(200+rand.IntN(1200)) * time.Millisecond)
		k.kill()
		stop()
		for _, d := range devices {
			unanswered += len(d.outbox)
		}
		if err := k.start(); err != nil {
			t.Fatal(err)
		}
		if round%5 == 4 || round == rounds-1 {
			k.drain(devices)
			k.check(devices)
		}
	}
	t.Logf("%d kills, %d pushes cut short and sent again", rounds, unanswered)
}
