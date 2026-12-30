// Package httpapi is Preston's HTTP surface: health checks, the REST API
// under /api/v1 (routed by code generated from shared/openapi.yaml) and
// the embedded single-page app.
package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"time"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/asking"
	"github.com/locodarwin/preston/server/internal/backup"
	"github.com/locodarwin/preston/server/internal/exchange"
	"github.com/locodarwin/preston/server/internal/files"
	"github.com/locodarwin/preston/server/internal/httpapi/api"
	"github.com/locodarwin/preston/server/internal/inbound"
	"github.com/locodarwin/preston/server/internal/linkimage"
	"github.com/locodarwin/preston/server/internal/notify"
	"github.com/locodarwin/preston/server/internal/ratelimit"
	"github.com/locodarwin/preston/server/internal/syncer"
	"github.com/locodarwin/preston/server/internal/updates"
)

// Pinger is the part of the database the readiness check needs.
type Pinger interface {
	PingContext(ctx context.Context) error
}

// Schema is the part of the database the admin page shows: its migration
// version, the newest this binary carries, and when it last migrated.
type Schema interface {
	SchemaVersion(ctx context.Context) (current, latest int64, err error)
	LastMigrated(ctx context.Context) (time.Time, error)
}

// InstanceHeader carries a server's InstanceFingerprint on /healthz.
const InstanceHeader = "Preston-Instance"

// InstanceFingerprint names an instance without giving its ID away.
func InstanceFingerprint(id string) string {
	sum := sha256.Sum256([]byte("preston instance " + id))
	return hex.EncodeToString(sum[:8])
}

// Deps is what the handlers need from the rest of the server.
type Deps struct {
	Log      *slog.Logger
	DB       Pinger
	Web      fs.FS
	Accounts *accounts.Service
	Sync     *syncer.Service
	Hub      *syncer.Hub
	Files    *files.Store
	Notify   *notify.Service
	// Asking has voice notes turned into text; nil when there is none (tests).
	Asking *asking.Service
	// Imports are the files people sent to be imported (exchange.go).
	Imports *exchange.Imports
	// Exports is the export made every day, or nil without a folder for it.
	Exports *exchange.Schedule
	// Mailbox is where notes are emailed to, or nil without one, and MailboxAddress what
	// people's addresses there look like.
	Mailbox        *inbound.Reader
	MailboxAddress string
	// Backup makes and lists backups for the admin page; nil when there
	// is none (tests).
	Backup *backup.Service
	// Schema, Dialect ("sqlite" or "postgres") and MailMode ("smtp",
	// "file" or "log") describe the instance on the admin page.
	Schema   Schema
	Dialect  string
	MailMode string
	// LocalKey turns on the desktop app's mode: the key signs its window in, once.
	LocalKey string
	// Updates is the newer release out, when one is known; nil when the
	// server does not ask.
	Updates func() *updates.Release
	// InstanceID is this server's own, from its database; /healthz names it
	// by a fingerprint, so preston config check can tell its base URL reaches
	// this Preston and not another.
	InstanceID string
	// BaseURL is the public URL, shown on the admin page.
	BaseURL string
	// Origin is the public scheme and host; requests that change data must
	// come from it.
	Origin string
	// HTTPS means the public URL is https: cookies are Secure and browsers
	// get HSTS.
	HTTPS bool
	// TrustedProxies are reverse proxies whose X-Forwarded-For is believed.
	TrustedProxies []*net.IPNet
	// SignInPerMinute limits sign-in attempts per client address, after a
	// burst of twice as many. Zero means the default of 10.
	SignInPerMinute int
	// InvitesPerHour limits the invitations each person sends, after a
	// burst of ten times as many (at least 20). Zero means the default of 2.
	InvitesPerHour int
	// ImageLinkAllow are addresses inside this server's network that images
	// put in by their link may be fetched from all the same.
	ImageLinkAllow []netip.AddrPort
	// APIReadsPerMinute and APIWritesPerMinute limit each user's calls to
	// the REST entity endpoints, after a burst of twice as many. Zero means
	// the defaults of 1,200 and 300.
	APIReadsPerMinute, APIWritesPerMinute int
}

// New returns the server's root handler.
func New(d Deps) (http.Handler, error) {
	spa, err := newSPA(d.Web)
	if err != nil {
		return nil, err
	}
	rate := d.SignInPerMinute
	if rate == 0 {
		rate = 10
	}
	invites := d.InvitesPerHour
	if invites == 0 {
		invites = 2
	}
	reads, writes := d.APIReadsPerMinute, d.APIWritesPerMinute
	if reads == 0 {
		reads = 1200
	}
	if writes == 0 {
		writes = 300
	}
	titles := linkimage.New(nil)
	titles.Timeout = 8 * time.Second
	h := &handlers{
		acc:         d.Accounts,
		sync:        d.Sync,
		hub:         d.Hub,
		files:       d.Files,
		log:         d.Log,
		https:       d.HTTPS,
		signInLimit: ratelimit.New(rate, 2*rate),
		notify:      d.Notify,
		asking:      d.Asking,
		// Three at once, then three an hour.
		testMailLimit: ratelimit.NewPerHour(3, 3),
		apiReads:      ratelimit.New(reads, 2*reads),
		apiWrites:     ratelimit.New(writes, 2*writes),
		// Ten at once, then thirty an hour.
		avatarLimit: ratelimit.NewPerHour(30, 10),
		renameLimit: ratelimit.NewPerHour(30, 10),
		// Every request counts, refused ones too, so asking for addresses
		// already taken cannot list who has an account.
		emailLimit: ratelimit.NewPerHour(5, 5),
		// By default twenty at once, then two an hour.
		inviteLimit: ratelimit.NewPerHour(invites, max(20, 10*invites)),
		// As Files: a folder of notes brought in sends every
		// picture in them. The notebook's own limit holds behind this.
		uploadLimit: ratelimit.NewPerHour(1000, 300),
		// Files take whole folders at once: three hundred, then a thousand
		// an hour, with each notebook's limit and the disk's room behind it.
		fileUploadLimit: ratelimit.NewPerHour(1000, 300),
		// Images fetched by their link: ten at once, then sixty an hour.
		linkImages:     linkimage.New(d.ImageLinkAllow),
		linkImageLimit: ratelimit.NewPerHour(60, 10),
		// Titles of links pasted: twenty at once, then two hundred an hour.
		linkTitles:     titles,
		linkTitleLimit: ratelimit.NewPerHour(200, 20),
		// Eight under way at once for each person, attachments and Files
		// together. The app sends Files two at a time and an attachment
		// one at a time from each tab, so a few tabs or devices, or a
		// script with a handful of workers, never meet it; many sent
		// slowly to hold the disk's room do.
		uploading: newUploading(8),
		imports:   d.Imports,
		mailbox:   d.Mailbox, mailboxAddress: d.MailboxAddress,
		scheduled:  d.Exports,
		exports:    make(chan struct{}, maxExports),
		exporting:  map[string]bool{},
		writeBytes: ratelimit.NewPerHour(writeBudget, writeBudget),
		pushWork:   ratelimit.NewPerHour(pushBudget, pushBudget),
		backup:     d.Backup,
		schema:     d.Schema,
		dialect:    d.Dialect,
		mailMode:   d.MailMode,
		updates:    d.Updates,
		baseURL:    d.BaseURL,
		local:      d.LocalKey != "",
		cookie:     cookieName,
	}
	if u, err := url.Parse(d.Origin); err == nil && d.LocalKey != "" && u.Port() != "" {
		h.cookie = cookieName + "_" + u.Port()
	}
	if d.LocalKey != "" {
		key := d.LocalKey
		h.localKey.Store(&key)
	}
	if u, err := url.Parse(d.Origin); err == nil && u.Host != "" {
		h.originHosts = []string{u.Host}
	}

	mux := http.NewServeMux()
	instance := ""
	if d.InstanceID != "" {
		instance = InstanceFingerprint(d.InstanceID)
	}
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		if instance != "" {
			w.Header().Set(InstanceHeader, instance)
		}
		_, _ = w.Write([]byte("ok\n"))
	})
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		if err := d.DB.PingContext(r.Context()); err != nil {
			d.Log.Warn("readiness check failed", "err", err)
			http.Error(w, "database unavailable\n", http.StatusServiceUnavailable)
			return
		}
		_, _ = w.Write([]byte("ok\n"))
	})
	mux.HandleFunc("GET /api/v1/sync/ws", h.syncSocket)
	mux.HandleFunc("GET "+mcpPath, noStream)
	mux.HandleFunc("DELETE "+mcpPath, noStream)
	api.HandlerWithOptions(h, api.StdHTTPServerOptions{
		BaseURL:    "/api/v1",
		BaseRouter: mux,
		ErrorHandlerFunc: func(w http.ResponseWriter, r *http.Request, err error) {
			writeError(w, http.StatusBadRequest, "invalid", err.Error())
		},
	})
	// The API reference is a page of the app, though it lives under /api/.
	mux.Handle("GET /api/docs", spa)
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		writeError(w, http.StatusNotFound, "not_found", "No such endpoint.")
	})
	mux.Handle("/", spa)

	var root http.Handler = mux
	root = h.authenticate(root)
	root = refuseNULs(root)
	h.inside = root
	if h.local {
		root = localOnly(root, d.Origin, d.LocalKey)
	}
	root = checkOrigin(root, d.Origin)
	root = withClientIP(root, d.TrustedProxies, d.Log)
	root = securityHeaders(root, spa.scriptHashes, d.HTTPS)
	root = tellTime(root)
	root = compressJSON(root)
	root = logRequests(root, d.Log)
	root = readDeadlines(root)
	root = recoverPanics(root, d.Log)
	return root, nil
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	// An encoding error here means the client went away; there is no one
	// left to tell.
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, api.Error{Error: code, Message: message})
}
