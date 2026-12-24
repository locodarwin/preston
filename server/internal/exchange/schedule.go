package exchange

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/backup"
	"github.com/locodarwin/preston/server/internal/files"
	"github.com/locodarwin/preston/server/internal/jobs"
	"github.com/locodarwin/preston/server/internal/mail"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// How the last scheduled export went, in instance_setting, for the admin page.
const (
	keyLastOK      = "export.last_ok_at"
	keyMissing     = "export.last_missing"
	keyLastError   = "export.last_error"
	keyLastErrorAt = "export.last_error_at"
	keySlot        = "export.slot"
)

const (
	jobExport = jobs.SlowLane + "export"
	// checkEvery is how often the server looks whether an export is due.
	checkEvery = 5 * time.Minute
	// unfinished is the folder an export is written in, until all of it is there.
	unfinished = ".preston-unfinished"
	// dated is what a whole one is called, by when it was begun, UTC.
	dated = "Preston 2006-01-02 150405"
)

// whole are the folders that this made: nothing else in there is ever removed.
var whole = regexp.MustCompile(`^Preston \d{4}-\d{2}-\d{2} \d{6}$`)

// ScheduleConfig is how the scheduled export runs.
type ScheduleConfig struct {
	// Dir is the folder that takes the exports, which must be there. Empty is no export.
	Dir string
	// Hour is the hour of the day, UTC, from which one is due.
	Hour int
	// Keep is how many are kept.
	Keep int
	// Mail queues an email; nil sends none.
	Mail func(ctx context.Context, m mail.Message) error
}

// Schedule exports all that this Preston's admins see to a folder on the server, every day.
type Schedule struct {
	st     *store.Store
	s      *syncer.Service
	files  *files.Store
	log    *slog.Logger
	runner *jobs.Runner
	cfg    ScheduleConfig
}

// NewSchedule registers the export with the runner, if there is a folder for it; without
// one it is nil.
func NewSchedule(st *store.Store, s *syncer.Service, store *files.Store, log *slog.Logger, runner *jobs.Runner, cfg ScheduleConfig) *Schedule {
	if cfg.Dir == "" {
		return nil
	}
	e := &Schedule{st: st, s: s, files: store, log: log, runner: runner, cfg: cfg}
	runner.HandleSlow(jobExport, func(ctx context.Context, _ []byte) error {
		if err := e.Run(ctx); err != nil && ctx.Err() != nil {
			return ctx.Err() // stopped, not broken: again after the restart
		}
		return nil
	})
	runner.Every("export schedule", checkEvery, e.due)
	return e
}

// due queues the export once its hour has come. The first one is made at once, so that
// whoever set the folder sees that it works.
func (e *Schedule) due(ctx context.Context) error {
	now := e.runner.Now()
	slot := backup.Slot(now, e.cfg.Hour)
	last, _, err := e.st.InstanceSetting(ctx, keySlot)
	if err != nil {
		return err
	}
	if at, err := time.Parse(time.RFC3339, last); err == nil && !at.Before(slot) {
		return nil
	}
	err = e.st.InTx(ctx, func(q store.Queries) error {
		if err := jobs.Enqueue(ctx, q, jobExport, struct{}{}, now, now); err != nil {
			return err
		}
		return q.UpsertInstanceSetting(ctx, sqlitedb.UpsertInstanceSettingParams{Key: keySlot, Value: slot.Format(time.RFC3339), UpdatedAt: now})
	})
	if err != nil {
		return err
	}
	e.runner.Wake()
	return nil
}

// Request queues an export to be made now.
func (e *Schedule) Request(ctx context.Context) error {
	return e.runner.Enqueue(ctx, jobExport, struct{}{})
}

// Run makes an export now, removes old ones, and records how it went.
func (e *Schedule) Run(ctx context.Context) error {
	missing, err := e.write(ctx)
	if err != nil {
		if ctx.Err() == nil {
			e.failed(ctx, err)
		}
		return err
	}
	for key, value := range map[string]string{keyLastOK: e.runner.Now().UTC().Format(time.RFC3339), keyMissing: strconv.Itoa(missing)} {
		if err := e.st.SetInstanceSetting(ctx, key, value); err != nil {
			e.log.Warn("record how the export went", "err", err)
		}
	}
	e.log.Info("exported to the folder", "dir", e.cfg.Dir, "missing_files", missing)
	return nil
}

func (e *Schedule) write(ctx context.Context) (missing int, err error) {
	// Never made here: a disk that is not mounted would have its folder made, and filled,
	// on the one below it.
	if info, err := os.Stat(e.cfg.Dir); errors.Is(err, os.ErrNotExist) {
		return 0, fmt.Errorf("the folder %s is not there", e.cfg.Dir)
	} else if err != nil {
		return 0, err
	} else if !info.IsDir() {
		return 0, fmt.Errorf("%s is not a folder", e.cfg.Dir)
	}
	at := filepath.Join(e.cfg.Dir, unfinished)
	if err := os.RemoveAll(at); err != nil {
		return 0, err
	}
	if err := os.Mkdir(at, 0o750); err != nil {
		return 0, err
	}
	defer func() {
		if err != nil {
			err = errors.Join(err, os.RemoveAll(at))
		}
	}()
	began := e.runner.Now().UTC()
	admins, err := e.st.ListInstanceAdmins(ctx)
	if err != nil {
		return 0, err
	}
	people := names{}
	for _, u := range admins {
		dir := at
		if len(admins) > 1 {
			// Each has a folder of what they see: another's own notes are not among it.
			dir = filepath.Join(at, people.free(syncer.FileName(u.Name)))
			if err := os.Mkdir(dir, 0o750); err != nil {
				return 0, err
			}
		}
		n, err := e.person(ctx, u.ID, dir)
		if err != nil {
			return 0, err
		}
		missing += n
	}
	if err := os.Rename(at, filepath.Join(e.cfg.Dir, began.Format(dated))); err != nil {
		return 0, err
	}
	e.prune()
	return missing, nil
}

// person writes a person's notebooks, one after another, each in a folder of its own.
func (e *Schedule) person(ctx context.Context, userID, dir string) (missing int, err error) {
	list, err := e.st.ListNotebooksForUser(ctx, userID)
	if err != nil {
		return 0, err
	}
	taken := names{}
	for _, nb := range list {
		x, err := e.s.Export(ctx, userID, nb.ID, syncer.ExportOf{})
		if err != nil {
			return 0, fmt.Errorf("%s: %w", nb.Name, err)
		}
		into := filepath.Join(dir, taken.free(x.Name))
		if err := os.Mkdir(into, 0o750); err != nil {
			return 0, err
		}
		if err := e.notebook(ctx, x, into); err != nil {
			return 0, fmt.Errorf("%s: %w", nb.Name, err)
		}
		missing += x.Missing
	}
	return missing, nil
}

func (e *Schedule) notebook(ctx context.Context, x *syncer.Export, dir string) (err error) {
	to, err := syncer.NewDirSink(dir)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, to.Close()) }()
	return x.Write(ctx, e.files, roomy{to, dir})
}

// roomy is a folder that is not filled to the last byte: others need the disk too.
type roomy struct {
	*syncer.DirSink
	dir string
}

func (r roomy) Create(name string, at time.Time) (io.Writer, error) {
	if err := files.CheckRoom(r.dir); err != nil {
		return nil, err
	}
	return r.DirSink.Create(name, at)
}

// names are the names taken in a folder, whatever their capitals.
type names map[string]bool

func (n names) free(name string) string {
	for i := 1; ; i++ {
		to := name
		if i > 1 {
			to = fmt.Sprintf("%s (%d)", name, i)
		}
		if key := strings.ToLower(to); !n[key] {
			n[key] = true
			return to
		}
	}
}

// kept are the whole exports there are, newest first.
func (e *Schedule) kept() ([]string, error) {
	list, err := os.ReadDir(e.cfg.Dir)
	if err != nil {
		return nil, err
	}
	out := []string{}
	for _, d := range list {
		if d.IsDir() && whole.MatchString(d.Name()) {
			out = append(out, d.Name())
		}
	}
	slices.SortFunc(out, func(a, b string) int { return strings.Compare(b, a) })
	return out, nil
}

func (e *Schedule) prune() {
	list, err := e.kept()
	for i, name := range list {
		if i >= e.cfg.Keep {
			err = errors.Join(err, os.RemoveAll(filepath.Join(e.cfg.Dir, name)))
		}
	}
	if err != nil {
		e.log.Warn("remove old exports", "err", err)
	}
}

// failed records a failure. The first after one that worked is emailed to the admins.
func (e *Schedule) failed(ctx context.Context, cause error) {
	e.log.Error("the scheduled export failed", "err", cause)
	ctx = context.WithoutCancel(ctx)
	was, err := e.Status(ctx)
	if err != nil {
		e.log.Warn("read how the export went", "err", err)
		return
	}
	for key, value := range map[string]string{keyLastError: cause.Error(), keyLastErrorAt: e.runner.Now().UTC().Format(time.RFC3339)} {
		if err := e.st.SetInstanceSetting(ctx, key, value); err != nil {
			e.log.Warn("record how the export went", "err", err)
		}
	}
	isFirst := was.LastErrorAt == nil || was.LastOKAt != nil && !was.LastOKAt.Before(*was.LastErrorAt)
	if !isFirst || e.cfg.Mail == nil {
		return
	}
	admins, err := e.st.ListInstanceAdmins(ctx)
	for _, u := range admins {
		err = errors.Join(err, e.cfg.Mail(ctx, mail.Message{To: u.Email, Subject: "Preston: the scheduled export failed", Text: fmt.Sprintf(
			"Preston could not export its notes on %s.\n\nThe error was: %s\n\nExports go to %s on the server. The earlier ones there are as they were. Check that the folder is there, can be written to and has room, then choose Export now in Settings, Admin.\n\nYou will not get another email about this until an export has worked again.\n",
			accounts.DateStyleOf(u).Day(e.runner.Now().In(accounts.Location(u)), true, e.runner.Now().In(accounts.Location(u))), cause, e.cfg.Dir)}))
	}
	if err != nil {
		e.log.Warn("email about the failed export", "err", err)
	}
}

// Status is how the scheduled export goes.
type Status struct {
	Dir         string
	Hour, Keep  int
	LastOKAt    *time.Time
	LastErrorAt *time.Time
	LastError   string
	// Missing is how many files the last one had to leave out, for they are not on the disk.
	Missing int
	// Kept are the folders of those that are there, newest first.
	Kept []string
}

// Status reads how it went.
func (e *Schedule) Status(ctx context.Context) (Status, error) {
	st := Status{Dir: e.cfg.Dir, Hour: e.cfg.Hour, Keep: e.cfg.Keep}
	values := map[string]string{}
	for _, key := range []string{keyLastOK, keyMissing, keyLastError, keyLastErrorAt} {
		v, _, err := e.st.InstanceSetting(ctx, key)
		if err != nil {
			return st, err
		}
		values[key] = v
	}
	when := func(key string) *time.Time {
		if t, err := time.Parse(time.RFC3339, values[key]); err == nil {
			return &t
		}
		return nil
	}
	st.LastOKAt, st.LastErrorAt, st.LastError = when(keyLastOK), when(keyLastErrorAt), values[keyLastError]
	st.Missing, _ = strconv.Atoi(values[keyMissing])
	var err error
	if st.Kept, err = e.kept(); err != nil {
		st.Kept = []string{} // what the last error is about
	}
	return st, nil
}
