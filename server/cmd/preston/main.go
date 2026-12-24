// Command preston is the whole Preston server: the web app, the API, sync and
// background jobs, in one binary.
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	stdlog "log"
	"log/slog"
	"maps"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/BurntSushi/toml"
	"github.com/google/uuid"
	"golang.org/x/crypto/acme/autocert"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/asking"
	"github.com/locodarwin/preston/server/internal/backup"
	"github.com/locodarwin/preston/server/internal/config"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/exchange"
	"github.com/locodarwin/preston/server/internal/files"
	"github.com/locodarwin/preston/server/internal/httpapi"
	"github.com/locodarwin/preston/server/internal/inbound"
	"github.com/locodarwin/preston/server/internal/jobs"
	"github.com/locodarwin/preston/server/internal/keyfile"
	"github.com/locodarwin/preston/server/internal/mail"
	"github.com/locodarwin/preston/server/internal/notify"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/syncer"
	"github.com/locodarwin/preston/server/internal/updates"
	"github.com/locodarwin/preston/server/internal/version"
	"github.com/locodarwin/preston/server/internal/webui"
)

const usage = `Usage: preston <command> [flags]

Commands:
  serve                     run the server
  config check              validate the settings, connect to the database, sign in to the
                            email server, and check the address reaches Preston
  mcp                       give an agent the notes as tools, over MCP on standard input and
                            output ("preston mcp -h" and docs/agents.md)
  user login-link <email>   print a one-time sign-in link for a user
  user make-admin <email>   make a user an admin of this Preston
  user reset-second-step <email> [--remove-passkeys]
                            take away a user's second step and recovery codes, so an
                            email link alone signs them in until they set one up again
                            or add a passkey; --remove-passkeys takes their passkeys too
  user unlink-organization <email>
                            unlink a user's account from their account at the
                            organization's provider, so the next sign-in with the
                            organization at that address links it again
  subnotebook list <email>      list someone's subnotebooks: their IDs and sizes, not their names
  subnotebook hand-over <subnotebook-id> <email>
                            make another member of its notebook the owner of a subnotebook, for
                            one whose owner can't be reached; both are told
  oidc status               show signing in with the organization (OpenID Connect)
  oidc off                  turn it off, giving everyone the email link back
  backup now                back up the database (the server may be running)
  backup list               list the backups
  restore <file>            replace the database with a backup (stop the server first)
  migrate-db --to <url>     copy the whole instance into another database
                            (sqlite://<path> or postgres://...; stop the server first)
  version                   print the version

Run "preston serve -h" for the settings each command accepts.
`

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "preston:", errorLine(err))
		os.Exit(1)
	}
}

func run(args []string) error {
	if len(args) == 0 {
		fmt.Fprint(os.Stderr, usage)
		return errors.New("no command given")
	}
	switch args[0] {
	case "serve":
		return serve(args[1:])
	case "config":
		if len(args) < 2 || args[1] != "check" {
			return errors.New(`unknown config command; try "preston config check"`)
		}
		return configCheck(args[2:])
	case "mcp":
		return mcpServe(args[1:], os.Stdin, os.Stdout)
	case "user":
		if len(args) >= 2 && args[1] == "login-link" {
			return loginLink(args[2:])
		}
		if len(args) >= 2 && args[1] == "make-admin" {
			return makeAdmin(args[2:])
		}
		if len(args) >= 2 && args[1] == "reset-second-step" {
			return resetSecondStep(args[2:], os.Stdout)
		}
		if len(args) >= 2 && args[1] == "unlink-organization" {
			return unlinkOrganization(args[2:], os.Stdout)
		}
		return errors.New(`unknown user command; try "preston user login-link <email>", "preston user make-admin <email>", "preston user reset-second-step <email>" or "preston user unlink-organization <email>"`)
	case "subnotebook":
		if len(args) >= 2 && args[1] == "list" {
			return listSubnotebooks(args[2:], os.Stdout)
		}
		if len(args) >= 2 && args[1] == "hand-over" {
			return handOverSubnotebook(args[2:], os.Stdout)
		}
		return errors.New(`unknown subnotebook command; try "preston subnotebook list <email>" or "preston subnotebook hand-over <subnotebook-id> <email>"`)
	case "oidc":
		return oidcRun(args[1:], os.Stdout)
	case "backup":
		if len(args) < 2 {
			return errors.New(`unknown backup command; try "preston backup now" or "preston backup list"`)
		}
		switch args[1] {
		case "now":
			return backupNow(args[2:])
		case "list":
			return backupList(args[2:])
		}
		return errors.New(`unknown backup command; try "preston backup now" or "preston backup list"`)
	case "restore":
		return restore(args[1:])
	case "migrate-db":
		return migrateDB(args[1:])
	case "version", "--version", "-v":
		fmt.Printf("preston %s (%s)\n", version.Version, version.Commit)
		return nil
	case "help", "--help", "-h":
		fmt.Print(usage)
		return nil
	default:
		fmt.Fprint(os.Stderr, usage)
		return fmt.Errorf("unknown command %q", args[0])
	}
}

func newLogger(cfg config.Config) *slog.Logger {
	var level slog.Level
	if err := level.UnmarshalText([]byte(cfg.LogLevel)); err != nil {
		level = slog.LevelInfo // unreachable: config validates the level
	}
	opts := &slog.HandlerOptions{Level: level}
	if cfg.LogFormat == "text" {
		return slog.New(slog.NewTextHandler(os.Stderr, opts))
	}
	return slog.New(slog.NewJSONHandler(os.Stderr, opts))
}

func serve(args []string) error {
	cfg, err := config.LoadFromOS("preston serve", args)
	if err != nil {
		return err
	}
	log := newLogger(cfg)
	log.Info("starting", "version", version.Version, "commit", version.Commit)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if cfg.ExitWithStdin == "on" {
		// However the app that started this ended, its end of the pipe closes.
		go func() {
			_, _ = io.Copy(io.Discard, os.Stdin)
			log.Info("standard input closed, stopping")
			stop()
		}()
	}

	unlock, err := waitForFolder(cfg)
	if err != nil {
		return err
	}
	defer unlock()
	address := filepath.Join(cfg.DataDir, addressFile)
	if err := os.Remove(address); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	d, err := db.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer func() { _ = d.Close() }()
	applied, err := backup.Prepare(ctx, d, cfg.BackupDir, log)
	if err != nil {
		if errors.Is(err, db.ErrNotOurs) || errors.Is(err, db.ErrDatabaseNewer) {
			return err // says it all
		}
		return fmt.Errorf("migrate: %w", err)
	}
	if applied > 0 {
		log.Info("migrated database", "dialect", d.Dialect, "applied", applied)
	}

	st := store.New(d)
	instanceID, err := st.InitInstanceSetting(ctx, "instance_id", uuid.Must(uuid.NewV7()).String())
	if err != nil {
		return fmt.Errorf("instance id: %w", err)
	}
	if err := backup.NoticePutBack(ctx, st, cfg.DataDir, log); err != nil {
		return fmt.Errorf("look whether the database is an older one: %w", err)
	}
	sender, err := mail.New(cfg.SMTPURL, cfg.MailFrom, log)
	if err != nil {
		return err
	}
	acc, err := newAccounts(cfg, st, sender, log)
	if err != nil {
		return err
	}
	// Before anything is sealed: secret.key must be the one that sealed
	// what the database holds.
	if err := checkSecretKey(ctx, st, keyfile.At(cfg.DataDir), cfg.ForgetSealed == "on", log); err != nil {
		return err
	}
	if cfg.Local == "on" {
		if err := acc.EnsureLocalOwner(ctx); err != nil {
			return fmt.Errorf("the local owner: %w", err)
		}
	} else if link, err := acc.SetupLink(ctx); err != nil {
		return fmt.Errorf("setup link: %w", err)
	} else if link != "" {
		log.Warn("Preston has no users yet. Open this one-time link to create the first account: " + link)
	}

	// A saved organization sign-in whose provider is inside this server's
	// network, which the server doesn't allow, is said so in the log.
	go acc.CheckOrgProvider(ctx)

	hub := syncer.NewHub(st, log)
	acc.SetEvents(hub)
	syncSvc := syncer.New(st, log, hub)
	syncer.SetAppAddress(cfg.BaseURL)
	hub.SetDocs(syncSvc)
	attachments, err := files.New(filepath.Join(cfg.DataDir, "attachments"))
	if err != nil {
		return fmt.Errorf("attachments: %w", err)
	}
	imports, err := exchange.NewImports(filepath.Join(cfg.DataDir, "imports"), syncSvc, attachments, log)
	if err != nil {
		return fmt.Errorf("imports: %w", err)
	}
	runner := jobs.New(st, log, nil)
	notifier := notify.New(st, log, runner, sender, syncSvc, hub, notify.Config{BaseURL: cfg.BaseURL, Email: mail.ModeOf(sender) != mail.ModeLog})
	syncSvc.SetWatcher(notifier)
	syncSvc.SetHandOverNotice(notify.SubnotebookHandedOver)
	acc.SetNotices(notifier)
	acc.SetContent(syncSvc)
	answers, meaning, speech := cfg.Models()
	asker := asking.New(st, syncSvc, log, asking.Config{Answers: answers, Meaning: meaning, Speech: speech, Files: attachments, Local: cfg.Local == "on", Secrets: keyfile.At(cfg.DataDir)})
	exportHour, exportKeep := cfg.Exports()
	exports := exchange.NewSchedule(st, syncSvc, attachments, log, runner, exchange.ScheduleConfig{
		Dir: cfg.ExportDir, Hour: exportHour, Keep: exportKeep, Mail: queueMail(st, runner)})
	backups := backup.New(st, log, runner, backupConfig(cfg, st, runner))
	// Whether a newer Preston is out, asked of GitHub once a day: only when
	// whoever runs this turned the check on.
	var newerRelease func() *updates.Release
	if cfg.ChecksForUpdates() {
		checker := updates.New(version.Version, log)
		newerRelease = checker.Newer
		go checker.Run(ctx)
	}
	runner.Every("maintenance", time.Hour, func(ctx context.Context) error {
		maintain(ctx, log, syncSvc, acc, attachments, cfg.BackupDir, runner.Now())
		return imports.Sweep(runner.Now())
	})
	// Jobs stop with the server, which waits for the ones under way to
	// record how they went before closing the database. They wait for the
	// notes' texts to be written again after an update: the purge goes by
	// them for the pictures that are still shown somewhere.
	jobsDone, rewritten := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(jobsDone)
		rewriteBodies(ctx, log, syncSvc)
		close(rewritten)
		// Apart from the jobs, which a slow language model must not hold up.
		reading := make(chan struct{})
		go func() {
			defer close(reading)
			asker.Run(ctx)
		}()
		runner.Run(ctx)
		<-reading
	}()

	// Nobody is answered before that is done, so that no device keeps something from the
	// middle of it, unless there is so much that the server would seem down.
	select {
	case <-rewritten:
	case <-time.After(rewriteWait):
		log.Info("still writing the notes' texts again; the rest is done while the server runs")
	case <-ctx.Done():
	}

	proxies, _ := cfg.ProxyNets() // validated by config
	// Checked when the settings were read.
	imageLinkAllow, _ := cfg.ImageLinkAddresses()
	mailbox, mailboxDone, err := startMailbox(ctx, cfg, st, log, syncSvc, attachments, rewritten)
	if err != nil {
		return err
	}
	deps := httpapi.Deps{
		Mailbox: mailbox, MailboxAddress: cfg.InboundAddress,
		Log:             log,
		DB:              d,
		Web:             webui.FS(),
		Accounts:        acc,
		Sync:            syncSvc,
		Hub:             hub,
		Files:           attachments,
		Notify:          notifier,
		Asking:          asker,
		Imports:         imports,
		Exports:         exports,
		Backup:          backups,
		Schema:          d,
		Dialect:         string(d.Dialect),
		MailMode:        mail.ModeOf(sender),
		LocalKey:        localKeyOf(cfg),
		InstanceID:      instanceID,
		Updates:         newerRelease,
		BaseURL:         cfg.BaseURL,
		Origin:          cfg.Origin(),
		HTTPS:           cfg.HTTPS(),
		TrustedProxies:  proxies,
		SignInPerMinute: cfg.SignInPerMinute(),
		InvitesPerHour:  cfg.InvitesPerHour(),
		ImageLinkAllow:  imageLinkAllow,
	}
	handler, err := httpapi.New(deps)
	if err != nil {
		return err
	}
	// The servers: one on listen, or with Preston's own HTTPS, one serving it
	// and one of plain HTTP for the certificate's checks and redirects.
	type server struct {
		srv *http.Server
		tls bool
	}
	var servers []server
	var certs *autocert.Manager
	if cfg.OwnHTTPS() {
		m := certManager(cfg)
		certs = m
		errLog := serverErrors(log)
		servers = []server{
			{&http.Server{
				Addr:              cfg.TLSListen,
				Handler:           handler,
				TLSConfig:         tlsConfig(m),
				ReadHeaderTimeout: 10 * time.Second,
				IdleTimeout:       120 * time.Second,
				ErrorLog:          errLog,
			}, true},
			{&http.Server{
				Addr:              cfg.TLSHTTPListen,
				Handler:           m.HTTPHandler(toHTTPS(cfg.BaseURL)),
				ReadHeaderTimeout: 10 * time.Second,
				IdleTimeout:       30 * time.Second,
				ErrorLog:          errLog,
			}, false},
		}
	} else {
		servers = []server{{&http.Server{
			Addr:              cfg.Listen,
			Handler:           handler,
			ReadHeaderTimeout: 10 * time.Second,
			IdleTimeout:       120 * time.Second,
		}, false}}
	}

	// Bound before saying so, so a port that cannot be had is the error
	// and nothing claims Preston is listening.
	listeners := make([]net.Listener, len(servers))
	for i, s := range servers {
		ln, err := net.Listen("tcp", s.srv.Addr)
		if err != nil {
			for _, l := range listeners[:i] {
				_ = l.Close()
			}
			return err
		}
		listeners[i] = ln
	}
	if cfg.Local == "on" {
		if err := os.WriteFile(address, []byte(cfg.BaseURL), 0o600); err != nil {
			log.Warn("write the address for agents on this computer", "err", err)
		}
		defer func() { _ = os.Remove(address) }()
	}
	errc := make(chan error, len(servers))
	for i, s := range servers {
		go func() {
			if s.tls {
				errc <- s.srv.ServeTLS(listeners[i], "", "")
			} else {
				errc <- s.srv.Serve(listeners[i])
			}
		}()
	}
	if certs != nil {
		go warmCertificate(log, certs, cfg.TLSDomain)
		log.Info("listening", "https", cfg.TLSListen, "http", cfg.TLSHTTPListen, "domain", cfg.TLSDomain,
			"base_url", cfg.BaseURL, "database", d.Dialect, "instance_id", instanceID)
	} else {
		log.Info("listening", "addr", cfg.Listen, "base_url", cfg.BaseURL,
			"database", d.Dialect, "instance_id", instanceID)
	}

	select {
	case err := <-errc:
		for _, s := range servers {
			_ = s.srv.Close()
		}
		return err
	case <-ctx.Done():
	}
	log.Info("shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	for _, s := range servers {
		if e := s.srv.Shutdown(shutdownCtx); e != nil && err == nil {
			err = e
		}
	}
	select {
	case <-jobsDone:
	case <-shutdownCtx.Done():
		log.Warn("jobs still running at shutdown")
	}
	select {
	case <-mailboxDone:
	case <-shutdownCtx.Done():
		log.Warn("still reading the mailbox at shutdown")
	}
	// A copy made of the database until now is an older one from now on.
	if e := backup.Count(shutdownCtx, st, cfg.DataDir); e != nil {
		log.Warn("count the database", "err", e)
	}
	return err
}

// startMailbox reads the mailbox that notes are emailed to until ctx ends, and closes done
// once it has stopped. Without one the reader is nil.
func startMailbox(ctx context.Context, cfg config.Config, st *store.Store, log *slog.Logger, s *syncer.Service, fs *files.Store, after <-chan struct{}) (*inbound.Reader, <-chan struct{}, error) {
	done := make(chan struct{})
	if cfg.IMAPURL == "" {
		close(done)
		return nil, done, nil
	}
	r, err := inbound.NewReader(inbound.New(st, log, s, fs, cfg.InboundAddress), cfg.IMAPURL, cfg.IMAPEvery(), cfg.IMAPAfter == "delete")
	if err != nil {
		return nil, nil, err
	}
	go func() {
		defer close(done)
		select {
		case <-after:
			r.Run(ctx)
		case <-ctx.Done():
		}
	}()
	return r, done, nil
}

// rewriteWait is how long the server puts off answering for rewriteBodies.
const rewriteWait = 20 * time.Second

// rewriteBodies writes the notes' texts again that this Preston writes otherwise than
// the one before. What rewriteWait leaves is done while the server answers, each note
// told to the devices as any change is; what a stop leaves, at the next start.
func rewriteBodies(ctx context.Context, log *slog.Logger, s *syncer.Service) {
	n, err := s.RewriteBodies(ctx)
	if err != nil && ctx.Err() == nil {
		log.Warn("write the notes' texts again", "err", err)
	}
	if n.Bodies > 0 || n.Failed > 0 {
		log.Info("wrote the notes' texts again as this version writes them", "written", n.Bodies, "left", n.Failed)
	}
}

// maintain is the hourly upkeep the job runner does: deleted items past
// the trash period are purged, attachment files that neither a row nor a
// backup names any more are removed, the sync log is compacted, and sign-in records past their
// use (ended sessions, used links, old security events) are removed.
func maintain(ctx context.Context, log *slog.Logger, s *syncer.Service, acc *accounts.Service, store *files.Store, backupDir string, now time.Time) {
	if n, err := acc.Tidy(ctx, now); err != nil {
		log.Warn("tidy sign-in records", "err", err)
	} else if n != (accounts.Tidied{}) {
		log.Info("removed sign-in records past their use", "sessions", n.Sessions, "links", n.MagicLinks,
			"email_changes", n.EmailChanges, "challenges", n.Challenges, "invites", n.Invites, "security_events", n.Events, "devices", n.Devices, "sign_in_steps", n.SignInSteps)
	}
	if n, err := s.Compact(ctx, now); err != nil {
		log.Warn("compact the sync log", "err", err)
	} else if n.Changes > 0 || n.Ops > 0 {
		log.Info("compacted the sync log", "changes", n.Changes, "ops", n.Ops)
	}
	if n, err := s.ForgetRuns(ctx, now); err != nil {
		log.Warn("forget what agents did", "err", err)
	} else if n > 0 {
		log.Info("forgot what agents did, past the time to undo it", "runs", n)
	}
	if n, err := s.Purge(ctx); err != nil {
		log.Warn("purge", "err", err)
	} else if n > 0 {
		log.Info("purged deleted items past the trash period", "rows", n)
	}
	// The database's own first (backup.StorageKeys).
	keep, err := s.StorageKeys(ctx)
	if err != nil {
		log.Warn("list attachment files", "err", err)
		return
	}
	backedUp, err := backup.StorageKeys(ctx, backupDir)
	if errors.Is(err, backup.ErrUnderWay) {
		return // the next hour's sweep will do
	}
	if err != nil {
		log.Warn("no unused attachment files are removed while a backup can't be read", "err", err)
		return
	}
	maps.Copy(keep, backedUp)
	if n, err := store.Sweep(keep, time.Hour); err != nil {
		log.Warn("sweep attachment files", "err", err)
	} else if n > 0 {
		log.Info("removed unused attachment files", "files", n)
	}
}

func newAccounts(cfg config.Config, st *store.Store, sender mail.Sender, log *slog.Logger) (*accounts.Service, error) {
	u, _ := url.Parse(cfg.BaseURL) // validated by config
	return accounts.New(st, sender, log, accounts.Config{
		BaseURL: cfg.BaseURL, Origin: cfg.Origin(), RPID: u.Hostname(), SignInMailAfter: true,
		Secrets: keyfile.At(cfg.DataDir), OIDCAllowPrivate: cfg.OIDCAllowPrivate == "on",
		Local: cfg.Local == "on",
	})
}

// loginLink prints a sign-in link for an admin who cannot receive email.
func loginLink(args []string) error {
	if len(args) == 0 || strings.HasPrefix(args[0], "-") {
		return errors.New("usage: preston user login-link <email> [settings flags]")
	}
	email := args[0]
	cfg, err := config.LoadFromOS("preston user login-link", args[1:])
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute) // room for a backup before migrating
	defer cancel()
	d, err := db.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer func() { _ = d.Close() }()
	log := newLogger(cfg)
	if _, err := backup.Prepare(ctx, d, cfg.BackupDir, log); err != nil {
		return err
	}
	sender, err := mail.New(cfg.SMTPURL, cfg.MailFrom, log)
	if err != nil {
		return err
	}
	acc, err := newAccounts(cfg, store.New(d), sender, log)
	if err != nil {
		return err
	}
	link, err := acc.LoginLink(ctx, email)
	if err != nil {
		return err
	}
	fmt.Println(link)
	fmt.Fprintln(os.Stderr, "The link works once and expires in 15 minutes.")
	return nil
}

// makeAdmin gives a user admin rights over the instance: the rescue when
// no admin is left who can, run by someone at the server.
func makeAdmin(args []string) error {
	if len(args) == 0 || strings.HasPrefix(args[0], "-") {
		return errors.New("usage: preston user make-admin <email> [settings flags]")
	}
	email := args[0]
	cfg, err := config.LoadFromOS("preston user make-admin", args[1:])
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute) // room for a backup before migrating
	defer cancel()
	d, err := db.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer func() { _ = d.Close() }()
	log := newLogger(cfg)
	if _, err := backup.Prepare(ctx, d, cfg.BackupDir, log); err != nil {
		return err
	}
	sender, err := mail.New(cfg.SMTPURL, cfg.MailFrom, log)
	if err != nil {
		return err
	}
	acc, err := newAccounts(cfg, store.New(d), sender, log)
	if err != nil {
		return err
	}
	u, err := acc.MakeAdmin(ctx, email)
	if err != nil {
		return err
	}
	fmt.Printf("%s (%s) is an admin of this Preston.\n", u.Name, u.Email)
	return nil
}

func localKeyOf(cfg config.Config) string {
	if cfg.Local == "on" {
		return cfg.LocalKey
	}
	return ""
}

func configCheck(args []string) error {
	cfg, err := config.LoadFromOS("preston config check", args)
	if err != nil {
		return err
	}
	fmt.Println("# Effective settings")
	if err := toml.NewEncoder(os.Stdout).Encode(cfg.Redacted()); err != nil {
		return err
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	d, err := db.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer func() { _ = d.Close() }()
	current, latest, err := d.SchemaVersion(ctx)
	if err != nil {
		return err
	}
	fmt.Printf("\n# Database\n%s reachable; schema at %d, this binary carries up to %d\n", d.Dialect, current, latest)
	if current > latest {
		return db.ErrDatabaseNewer
	}
	instance, _, err := store.New(d).InstanceSetting(ctx, "instance_id")
	if err != nil {
		return err
	}

	// What else must work: email out, and the address.
	problems := 0
	report := func(heading, what string, err error) {
		fmt.Printf("\n# %s\n", heading)
		if err != nil {
			problems++
			fmt.Printf("PROBLEM: %v\n", err)
			return
		}
		fmt.Println(what)
	}
	check := func() (context.Context, context.CancelFunc) {
		return context.WithTimeout(context.Background(), 30*time.Second)
	}
	if cfg.Local != "on" {
		c, done := check()
		_, what, err := mail.Check(c, cfg.SMTPURL, cfg.MailFrom)
		done()
		report("Email", what, err)
		c, done = check()
		what, err = checkAddress(c, cfg.BaseURL, instance)
		done()
		report("Address", what, err)
		if cfg.IMAPURL != "" {
			c, done = check()
			what, err = inbound.CheckMailbox(c, cfg.IMAPURL)
			done()
			report("The mailbox notes are emailed to", what, err)
		}
	}
	if problems > 0 {
		return fmt.Errorf("%d %s to fix", problems, map[bool]string{true: "problem", false: "problems"}[problems == 1])
	}
	fmt.Println("\nOK")
	return nil
}

// checkAddress says whether the base URL reaches this Preston: its /healthz
// answers, with the fingerprint of the instance in this database.
func checkAddress(ctx context.Context, base, instance string) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimSuffix(base, "/")+"/healthz", nil)
	if err != nil {
		return "", err
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("%s cannot be reached from this machine: %w. Some routers do not let a machine reach its own public address; try it from another", base, err)
	}
	defer func() { _ = res.Body.Close() }()
	got := res.Header.Get(httpapi.InstanceHeader)
	switch {
	case res.StatusCode != http.StatusOK || got == "":
		return "", fmt.Errorf("%s answers, but not as Preston (status %d); is the proxy pointed at Preston?", base, res.StatusCode)
	case instance == "":
		return base + " reaches a Preston; this database has not been started yet, so which one cannot be told", nil
	case got != httpapi.InstanceFingerprint(instance):
		return "", fmt.Errorf("%s reaches a Preston, but not this one: another database answers there", base)
	}
	return base + " reaches this Preston", nil
}

// serverErrors is the HTTP servers' error log for Preston's own HTTPS. A port open
// to the internet meets scanners all day, each failed handshake a line ("http:
// TLS handshake error from ..."), so those are logged at Debug, where they
// don't bury the warnings that matter.
func serverErrors(log *slog.Logger) *stdlog.Logger {
	return stdlog.New(errorLines{log}, "", 0)
}

type errorLines struct{ log *slog.Logger }

func (e errorLines) Write(p []byte) (int, error) {
	line := strings.TrimSuffix(string(p), "\n")
	level := slog.LevelWarn
	if strings.HasPrefix(line, "http: TLS handshake error") {
		level = slog.LevelDebug
	}
	e.log.Log(context.Background(), level, line)
	return len(p), nil
}
