// Package config loads Preston's settings. Precedence, highest first:
// command-line flags, PRESTON_* environment variables, a TOML file, defaults.
package config

import (
	"errors"
	"flag"
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/BurntSushi/toml"

	"github.com/locodarwin/preston/server/internal/llm"
)

// Config is every setting the server reads at startup.
type Config struct {
	Listen      string `toml:"listen"`
	BaseURL     string `toml:"base_url"`
	DataDir     string `toml:"data_dir"`
	DatabaseURL string `toml:"database_url"`
	LogFormat   string `toml:"log_format"`
	LogLevel    string `toml:"log_level"`
	SMTPURL     string `toml:"smtp_url"`
	MailFrom    string `toml:"mail_from"`
	// IMAPURL is the mailbox that people email notes to; empty is none.
	IMAPURL string `toml:"imap_url"`
	// InboundAddress is what a person's address there looks like, with {token} in it.
	InboundAddress string `toml:"inbound_address"`
	// IMAPPoll is how often it is looked in, in seconds.
	IMAPPoll string `toml:"imap_poll"`
	// IMAPAfter is what becomes of mail once dealt with: keep or delete.
	IMAPAfter string `toml:"imap_after"`
	// Local is the desktop app's mode, on or off: one person on one computer, no
	// sign-in, nobody else and nothing leaving it.
	Local string `toml:"local"`
	// LocalKey signs the app's window in, once, as it starts. An environment
	// variable, as a flag would show in the list of processes.
	LocalKey string `toml:"local_key"`
	// ExitWithStdin stops the server when its input closes, on or off, so that it
	// can't outlive the desktop app that started it however that app ended.
	ExitWithStdin string `toml:"exit_with_stdin"`
	// TrustedProxies is a comma-separated list of addresses and CIDRs
	// whose X-Forwarded-For header is believed, such as Caddy's network.
	// An address alone is that one machine, as the log's warning names it.
	TrustedProxies string `toml:"trusted_proxies"`
	// SignInRate is how many sign-in attempts one address may make a
	// minute, after a burst of twice that.
	SignInRate string `toml:"sign_in_rate"`
	// InviteRate is how many invitations one person may send an hour,
	// after a burst of ten times that (at least 20).
	InviteRate string `toml:"invite_rate"`
	// OIDCAllowPrivate lets the organization sign-in reach a provider inside
	// this server's network, such as a self-hosted Keycloak: on or off.
	OIDCAllowPrivate string `toml:"oidc_allow_private"`
	// ForgetSealed lets Preston start when secret.key doesn't open what it
	// sealed in the database, giving those up: on or off.
	ForgetSealed string `toml:"forget_sealed"`
	// ImageLinkAllow lists addresses inside this server's network (IP and
	// port, separated by commas) that images put in by their link may be
	// fetched from all the same; any other inside address is refused.
	ImageLinkAllow string `toml:"image_link_allow"`
	// Backup turns the nightly backup on or off.
	Backup string `toml:"backup"`
	// BackupDir holds the backups; empty means <data_dir>/backups.
	BackupDir string `toml:"backup_dir"`
	// BackupHour is the hour, UTC, from which the nightly backup is due.
	BackupHour string `toml:"backup_hour"`
	// ExportDir is a folder on the server that takes a readable export of the notes every
	// day; empty is none. It has to be there already.
	ExportDir string `toml:"export_dir"`
	// ExportHour is the hour, UTC, from which it is due, and ExportKeep how many are kept.
	ExportHour string `toml:"export_hour"`
	ExportKeep string `toml:"export_keep"`
	// TLSDomain is the domain Preston gets its own HTTPS certificate for, from
	// Let's Encrypt; empty leaves HTTPS to a proxy in front of it.
	TLSDomain string `toml:"tls_domain"`
	// TLSEmail is told of the certificate's problems by Let's Encrypt; optional.
	TLSEmail string `toml:"tls_email"`
	// TLSCA is the ACME directory certificates come from; empty is Let's Encrypt's.
	TLSCA string `toml:"tls_ca"`
	// TLSListen is where HTTPS is served, and TLSHTTPListen where plain HTTP
	// answers the certificate's checks and sends everyone else to HTTPS.
	TLSListen     string `toml:"tls_listen"`
	TLSHTTPListen string `toml:"tls_http_listen"`
	// UpdateCheck asks GitHub once a day for the latest release, so Settings,
	// Admin can say when a newer Preston is out: on or off. Off unless turned on:
	// by default Preston asks nothing of any outside service.
	UpdateCheck string `toml:"update_check"`
	// AskURL, AskModel and AskKey are the language model that answers questions, and
	// MeaningURL, MeaningModel and MeaningKey the one that says what a text means. Set
	// here, they can't be changed in Settings, Admin.
	AskURL       string `toml:"ask_url"`
	AskModel     string `toml:"ask_model"`
	AskKey       string `toml:"ask_key"`
	MeaningURL   string `toml:"meaning_url"`
	MeaningModel string `toml:"meaning_model"`
	MeaningKey   string `toml:"meaning_key"`
	// SpeechURL, SpeechModel and SpeechKey are the server that turns speech into text.
	SpeechURL   string `toml:"speech_url"`
	SpeechModel string `toml:"speech_model"`
	SpeechKey   string `toml:"speech_key"`
}

// setting ties one field to its flag, environment variable and help text.
type setting struct {
	flag, env, help string
	field           func(*Config) *string
}

var settings = []setting{
	{"listen", "PRESTON_LISTEN", "address to listen on", func(c *Config) *string { return &c.Listen }},
	{"base-url", "PRESTON_BASE_URL", "public URL of this instance; a domain or subdomain, never a sub-path", func(c *Config) *string { return &c.BaseURL }},
	{"data-dir", "PRESTON_DATA_DIR", "directory for the SQLite database, attachments and backups", func(c *Config) *string { return &c.DataDir }},
	{"database-url", "PRESTON_DATABASE_URL", "sqlite://<path> or postgres://...; defaults to SQLite in the data directory", func(c *Config) *string { return &c.DatabaseURL }},
	{"log-format", "PRESTON_LOG_FORMAT", "json or text", func(c *Config) *string { return &c.LogFormat }},
	{"log-level", "PRESTON_LOG_LEVEL", "debug, info, warn or error", func(c *Config) *string { return &c.LogLevel }},
	{"smtp-url", "PRESTON_SMTP_URL", "smtp://user:pass@host:587, smtps://...:465 or file:///dir; empty writes email to the log", func(c *Config) *string { return &c.SMTPURL }},
	{"mail-from", "PRESTON_MAIL_FROM", "sender address for email; defaults to preston@ the base URL's host", func(c *Config) *string { return &c.MailFrom }},
	{"imap-url", "PRESTON_IMAP_URL", "the mailbox people email notes to: imaps://user:pass@host:993/INBOX, or imap://... for STARTTLS; empty turns it off", func(c *Config) *string { return &c.IMAPURL }},
	{"inbound-address", "PRESTON_INBOUND_ADDRESS", "what a person's address there looks like, such as preston+{token}@example.com or {token}@in.example.com", func(c *Config) *string { return &c.InboundAddress }},
	{"imap-poll", "PRESTON_IMAP_POLL", "how often to look in the mailbox, in seconds", func(c *Config) *string { return &c.IMAPPoll }},
	{"imap-after", "PRESTON_IMAP_AFTER", "what becomes of mail for Preston once dealt with: keep or delete", func(c *Config) *string { return &c.IMAPAfter }},
	{"local", "PRESTON_LOCAL", "the desktop app's mode, for one person on this computer: on or off", func(c *Config) *string { return &c.Local }},
	{"local-key", "PRESTON_LOCAL_KEY", "signs the desktop app's window in, once; set by the app, in the environment", func(c *Config) *string { return &c.LocalKey }},
	{"exit-with-stdin", "PRESTON_EXIT_WITH_STDIN", "stop when standard input closes: on or off", func(c *Config) *string { return &c.ExitWithStdin }},
	{"sign-in-rate", "PRESTON_SIGN_IN_RATE", "sign-in attempts allowed per minute from one address", func(c *Config) *string { return &c.SignInRate }},
	{"invite-rate", "PRESTON_INVITE_RATE", "invitations one person may send an hour, after a burst of ten times as many (at least 20)", func(c *Config) *string { return &c.InviteRate }},
	{"backup", "PRESTON_BACKUP", "nightly backup of the database: on or off", func(c *Config) *string { return &c.Backup }},
	{"backup-dir", "PRESTON_BACKUP_DIR", "directory for backups; defaults to backups in the data directory", func(c *Config) *string { return &c.BackupDir }},
	{"backup-hour", "PRESTON_BACKUP_HOUR", "hour of the day, UTC, from 0 to 23, at which the nightly backup is made", func(c *Config) *string { return &c.BackupHour }},
	{"export-dir", "PRESTON_EXPORT_DIR", "a folder that is there already, for an export of the notes as Markdown every day; empty makes none", func(c *Config) *string { return &c.ExportDir }},
	{"export-hour", "PRESTON_EXPORT_HOUR", "hour of the day, UTC, from 0 to 23, at which that export is made", func(c *Config) *string { return &c.ExportHour }},
	{"export-keep", "PRESTON_EXPORT_KEEP", "how many of those exports are kept, from 1 to 100", func(c *Config) *string { return &c.ExportKeep }},
	{"oidc-allow-private", "PRESTON_OIDC_ALLOW_PRIVATE", "let the organization sign-in reach a provider inside this server's network, such as a self-hosted Keycloak or Authentik: on or off", func(c *Config) *string { return &c.OIDCAllowPrivate }},
	{"forget-sealed", "PRESTON_FORGET_SEALED", "start even though secret.key doesn't open what Preston sealed in the database, giving those secrets up; for one start, after losing the key: on or off", func(c *Config) *string { return &c.ForgetSealed }},
	{"image-link-allow", "PRESTON_IMAGE_LINK_ALLOW", "addresses inside this server's network, as IP:port separated by commas, that images put in by their link may still be fetched from", func(c *Config) *string { return &c.ImageLinkAllow }},
	{"tls-domain", "PRESTON_TLS_DOMAIN", "a domain to get Preston's own HTTPS certificate for, from Let's Encrypt; empty leaves HTTPS to a proxy", func(c *Config) *string { return &c.TLSDomain }},
	{"tls-email", "PRESTON_TLS_EMAIL", "an address Let's Encrypt writes to about the certificate; optional", func(c *Config) *string { return &c.TLSEmail }},
	{"tls-ca", "PRESTON_TLS_CA", "the ACME directory certificates come from; empty is Let's Encrypt's", func(c *Config) *string { return &c.TLSCA }},
	{"tls-listen", "PRESTON_TLS_LISTEN", "where HTTPS is served, with tls_domain set", func(c *Config) *string { return &c.TLSListen }},
	{"tls-http-listen", "PRESTON_TLS_HTTP_LISTEN", "where plain HTTP answers the certificate's checks and sends people to HTTPS, with tls_domain set", func(c *Config) *string { return &c.TLSHTTPListen }},
	{"update-check", "PRESTON_UPDATE_CHECK", "ask GitHub once a day whether a newer Preston is out, sending nothing else: on or off", func(c *Config) *string { return &c.UpdateCheck }},
	{"ask-url", "PRESTON_ASK_URL", "where the language model is that answers questions about notes, such as http://192.168.1.20:11434/v1; empty leaves it to Settings, Admin", func(c *Config) *string { return &c.AskURL }},
	{"ask-model", "PRESTON_ASK_MODEL", "the name of that model", func(c *Config) *string { return &c.AskModel }},
	{"ask-key", "PRESTON_ASK_KEY", "a key for it, if it needs one", func(c *Config) *string { return &c.AskKey }},
	{"meaning-url", "PRESTON_MEANING_URL", "where the model is that finds notes by meaning (embeddings); empty leaves it to Settings, Admin", func(c *Config) *string { return &c.MeaningURL }},
	{"meaning-model", "PRESTON_MEANING_MODEL", "the name of that model", func(c *Config) *string { return &c.MeaningModel }},
	{"meaning-key", "PRESTON_MEANING_KEY", "a key for it, if it needs one", func(c *Config) *string { return &c.MeaningKey }},
	{"speech-url", "PRESTON_SPEECH_URL", "where the server is that turns voice notes into text, such as http://192.168.1.20:8000/v1; empty leaves it to Settings, Admin", func(c *Config) *string { return &c.SpeechURL }},
	{"speech-model", "PRESTON_SPEECH_MODEL", "the name of its model, such as whisper-1", func(c *Config) *string { return &c.SpeechModel }},
	{"speech-key", "PRESTON_SPEECH_KEY", "a key for it, if it needs one", func(c *Config) *string { return &c.SpeechKey }},
	{"trusted-proxies", "PRESTON_TRUSTED_PROXIES", "comma-separated addresses or CIDRs of reverse proxies whose X-Forwarded-For is trusted", func(c *Config) *string { return &c.TrustedProxies }},
}

// Defaults returns the settings used when nothing else sets them.
func Defaults() Config {
	return Config{
		Listen:           "127.0.0.1:8094",
		BaseURL:          "http://localhost:8094",
		DataDir:          "data",
		LogFormat:        "json",
		LogLevel:         "info",
		SignInRate:       "10",
		InviteRate:       "2",
		IMAPPoll:         "60",
		IMAPAfter:        "keep",
		OIDCAllowPrivate: "off",
		ForgetSealed:     "off",
		Local:            "off",
		ExitWithStdin:    "off",
		Backup:           "on",
		BackupHour:       "3",
		ExportHour:       "4",
		ExportKeep:       "3",
		TLSListen:        ":443",
		TLSHTTPListen:    ":80",
		UpdateCheck:      "off",
	}
}

// Load parses args (without the program and subcommand names) and applies
// the environment and the config file named by --config or PRESTON_CONFIG.
func Load(name string, args []string, getenv func(string) string) (Config, error) {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	configFile := fs.String("config", "", "path to a TOML config file (env PRESTON_CONFIG)")
	flagValues := make(map[string]*string, len(settings))
	for _, s := range settings {
		flagValues[s.flag] = fs.String(s.flag, "", fmt.Sprintf("%s (env %s)", s.help, s.env))
	}
	if err := fs.Parse(args); err != nil {
		return Config{}, err
	}
	if fs.NArg() > 0 {
		return Config{}, fmt.Errorf("unexpected argument %q", fs.Arg(0))
	}

	cfg := Defaults()

	path := *configFile
	if path == "" {
		path = getenv("PRESTON_CONFIG")
	}
	baseSet := false
	if path != "" {
		md, err := toml.DecodeFile(path, &cfg)
		baseSet = md.IsDefined("base_url")
		if err != nil {
			return Config{}, fmt.Errorf("config file %s: %w", path, err)
		}
		if undecoded := md.Undecoded(); len(undecoded) > 0 {
			return Config{}, fmt.Errorf("config file %s: unknown setting %q", path, undecoded[0].String())
		}
	}

	for _, s := range settings {
		if v := getenv(s.env); v != "" {
			*s.field(&cfg) = v
		}
	}

	given := map[string]bool{}
	fs.Visit(func(f *flag.Flag) { given[f.Name] = true })
	baseSet = baseSet || given["base-url"] || getenv("PRESTON_BASE_URL") != ""
	for _, s := range settings {
		if given[s.flag] {
			*s.field(&cfg) = *flagValues[s.flag]
		}
	}

	// With Preston's own HTTPS, the address people use is the domain's.
	if cfg.TLSDomain != "" && !baseSet {
		cfg.BaseURL = "https://" + cfg.TLSDomain
	}
	if cfg.DatabaseURL == "" {
		cfg.DatabaseURL = "sqlite://" + filepath.Join(cfg.DataDir, "preston.db")
	}
	if cfg.BackupDir == "" {
		cfg.BackupDir = filepath.Join(cfg.DataDir, "backups")
	}
	if cfg.MailFrom == "" {
		if u, err := url.Parse(cfg.BaseURL); err == nil && u.Hostname() != "" {
			cfg.MailFrom = "Preston <preston@" + u.Hostname() + ">"
		}
	}
	return cfg, cfg.Validate()
}

// Env are the environment's names for the settings, and for the file that holds them.
func Env() []string {
	out := []string{"PRESTON_CONFIG"}
	for _, s := range settings {
		out = append(out, s.env)
	}
	return out
}

// LoadFromOS is Load with the real environment.
func LoadFromOS(name string, args []string) (Config, error) {
	return Load(name, args, os.Getenv)
}

// validateLocal holds the desktop app's mode to what makes it safe: reachable from
// this computer alone, over the database that needs nothing else running.
func (c Config) validateLocal() error {
	switch c.ExitWithStdin {
	case "on", "off":
	default:
		return fmt.Errorf("exit_with_stdin: %q is not on or off", c.ExitWithStdin)
	}
	switch c.Local {
	case "off":
		return nil
	case "on":
	default:
		return fmt.Errorf("local: %q is not on or off", c.Local)
	}
	host, _, err := net.SplitHostPort(c.Listen)
	if ip := net.ParseIP(host); err != nil || ip == nil || !ip.IsLoopback() {
		return fmt.Errorf("local: listen must be on this computer alone, such as 127.0.0.1:8894, not %q", c.Listen)
	}
	base, err := url.Parse(c.BaseURL)
	if err != nil {
		return fmt.Errorf("base_url: %w", err)
	}
	if ip := net.ParseIP(base.Hostname()); ip == nil || !ip.IsLoopback() {
		return fmt.Errorf("local: base_url must be on this computer alone, such as http://127.0.0.1:8894, not %q", c.BaseURL)
	}
	if len(c.LocalKey) < 32 {
		return errors.New("local: local_key must be at least 32 characters")
	}
	if !strings.HasPrefix(c.DatabaseURL, "sqlite://") {
		return errors.New("local: uses SQLite")
	}
	if c.SMTPURL != "" {
		return errors.New("local: nothing leaves this computer, so smtp_url must be empty")
	}
	if c.IMAPURL != "" {
		return errors.New("local: nothing leaves this computer, so imap_url must be empty")
	}
	if c.TLSDomain != "" {
		return errors.New("local: nothing leaves this computer, so tls_domain must be empty")
	}
	if c.AskURL != "" || c.MeaningURL != "" {
		return errors.New("local: nothing leaves this computer, so ask_url and meaning_url must be empty")
	}
	if c.OIDCAllowPrivate == "on" {
		return errors.New("local: nobody signs in with an organization on this computer, so oidc_allow_private must be off")
	}
	return nil
}

// validateIMAP holds the settings of emailing notes in together: the mailbox, and what an
// address that reaches it looks like.
func (c Config) validateIMAP() error {
	if n, err := strconv.Atoi(c.IMAPPoll); err != nil || n < 1 || n > 86400 {
		return fmt.Errorf("imap_poll: %q is not a whole number of seconds from 1 to 86400", c.IMAPPoll)
	}
	if c.IMAPAfter != "keep" && c.IMAPAfter != "delete" {
		return fmt.Errorf("imap_after: %q is not keep or delete", c.IMAPAfter)
	}
	if c.IMAPURL == "" && c.InboundAddress == "" {
		return nil
	}
	if c.IMAPURL == "" || c.InboundAddress == "" {
		return errors.New("imap_url and inbound_address: set both, or neither")
	}
	u, err := url.Parse(c.IMAPURL)
	if err != nil {
		// The parser's message would repeat the password.
		return errors.New("imap_url: is not a URL; a password with special characters must be percent-encoded")
	}
	switch u.Scheme {
	case "imaps", "imap":
		if u.Host == "" || u.User == nil {
			return errors.New("imap_url: needs a user and a host, as in imaps://user:pass@host:993/INBOX")
		}
		if ip := net.ParseIP(u.Hostname()); u.Query().Get("tls") == "none" && u.Hostname() != "localhost" && (ip == nil || !ip.IsLoopback()) {
			return errors.New("imap_url: tls=none is only for a mailbox on this machine")
		}
	case "file": // a folder of .eml files, for tests
	default:
		return errors.New("imap_url: must start with imaps:// or imap://")
	}
	local, domain, ok := strings.Cut(c.InboundAddress, "@")
	if !ok || domain == "" || strings.ContainsAny(domain, "@{") || strings.Count(local, "{token}") != 1 {
		return fmt.Errorf("inbound_address: %q must look like preston+{token}@example.com or {token}@in.example.com", c.InboundAddress)
	}
	return nil
}

// IMAPEvery is how often to look in the mailbox.
func (c Config) IMAPEvery() time.Duration {
	n, _ := strconv.Atoi(c.IMAPPoll)
	return time.Duration(n) * time.Second
}

// domainName is a name a certificate can be had for: labels of letters,
// digits and hyphens, ending in a top-level name of letters.
var domainName = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$`)

// validateTLS holds Preston's own HTTPS to what can work: a domain that can
// have a certificate, the public address on it, and places to listen.
func (c Config) validateTLS() error {
	if c.TLSDomain == "" {
		return nil
	}
	u, _ := url.Parse(c.BaseURL) // checked by Validate
	if u.Scheme != "https" || u.Hostname() != c.TLSDomain || (u.Port() != "" && u.Port() != "443") {
		return fmt.Errorf("base_url: with tls_domain set it must be https://%s, or left out to be that, not %q", c.TLSDomain, c.BaseURL)
	}
	if c.TLSEmail != "" {
		local, domain, ok := strings.Cut(c.TLSEmail, "@")
		if !ok || local == "" || !strings.Contains(domain, ".") || strings.ContainsAny(c.TLSEmail, " \t<>,") {
			return fmt.Errorf("tls_email: %q is not an email address", c.TLSEmail)
		}
	}
	if c.TLSCA != "" {
		if ca, err := url.Parse(c.TLSCA); err != nil || ca.Scheme != "https" || ca.Host == "" {
			return fmt.Errorf("tls_ca: %q is not an https URL of an ACME directory", c.TLSCA)
		}
	}
	for name, addr := range map[string]string{"tls_listen": c.TLSListen, "tls_http_listen": c.TLSHTTPListen} {
		if _, port, err := net.SplitHostPort(addr); err != nil || port == "" {
			return fmt.Errorf("%s: %q is not an address to listen on, such as :443", name, addr)
		}
	}
	if c.TLSListen == c.TLSHTTPListen {
		return errors.New("tls_listen and tls_http_listen: must not be the same")
	}
	return nil
}

// Validate reports the first setting that cannot work.
func (c Config) Validate() error {
	if c.Listen == "" {
		return errors.New("listen: must not be empty")
	}
	// Before the base URL, which is made from it.
	if c.TLSDomain != "" && (!domainName.MatchString(c.TLSDomain) || len(c.TLSDomain) > 253) {
		return fmt.Errorf("tls_domain: %q is not a domain name in lower case, such as preston.example.com, with no https:// or port", c.TLSDomain)
	}
	u, err := url.Parse(c.BaseURL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return fmt.Errorf("base_url: %q is not an absolute http or https URL", c.BaseURL)
	}
	if u.Path != "" && u.Path != "/" {
		return fmt.Errorf("base_url: %q has a path; Preston needs its own domain or subdomain", c.BaseURL)
	}
	if c.DataDir == "" {
		return errors.New("data_dir: must not be empty")
	}
	if !strings.HasPrefix(c.DatabaseURL, "sqlite://") &&
		!strings.HasPrefix(c.DatabaseURL, "postgres://") &&
		!strings.HasPrefix(c.DatabaseURL, "postgresql://") {
		return fmt.Errorf("database_url: must start with sqlite://, postgres:// or postgresql://")
	}
	if n, err := strconv.Atoi(c.SignInRate); err != nil || n < 1 {
		return fmt.Errorf("sign_in_rate: %q is not a positive whole number", c.SignInRate)
	}
	if n, err := strconv.Atoi(c.InviteRate); err != nil || n < 1 {
		return fmt.Errorf("invite_rate: %q is not a positive whole number", c.InviteRate)
	}
	if err := c.validateLocal(); err != nil {
		return err
	}
	if err := c.validateTLS(); err != nil {
		return err
	}
	if err := c.validateIMAP(); err != nil {
		return err
	}
	switch c.OIDCAllowPrivate {
	case "on", "off":
	default:
		return fmt.Errorf("oidc_allow_private: %q is not on or off", c.OIDCAllowPrivate)
	}
	switch c.ForgetSealed {
	case "on", "off":
	default:
		return fmt.Errorf("forget_sealed: %q is not on or off", c.ForgetSealed)
	}
	if _, err := c.ImageLinkAddresses(); err != nil {
		return err
	}
	for _, m := range []struct{ name, url, model string }{{"ask", c.AskURL, c.AskModel}, {"meaning", c.MeaningURL, c.MeaningModel}, {"speech", c.SpeechURL, c.SpeechModel}} {
		if (m.url == "") != (m.model == "") {
			return fmt.Errorf("%s_url and %s_model: set both or neither", m.name, m.name)
		}
		if _, err := llm.CleanAddress(m.url); err != nil {
			return fmt.Errorf("%s_url: %w", m.name, err)
		}
	}
	switch c.UpdateCheck {
	case "on", "off":
	default:
		return fmt.Errorf("update_check: %q is not on or off", c.UpdateCheck)
	}
	switch c.Backup {
	case "on", "off":
	default:
		return fmt.Errorf("backup: %q is not on or off", c.Backup)
	}
	if n, err := strconv.Atoi(c.BackupHour); err != nil || n < 0 || n > 23 {
		return fmt.Errorf("backup_hour: %q is not an hour from 0 to 23", c.BackupHour)
	}
	if n, err := strconv.Atoi(c.ExportHour); err != nil || n < 0 || n > 23 {
		return fmt.Errorf("export_hour: %q is not an hour from 0 to 23", c.ExportHour)
	}
	if n, err := strconv.Atoi(c.ExportKeep); err != nil || n < 1 || n > 100 {
		return fmt.Errorf("export_keep: %q is not a number from 1 to 100", c.ExportKeep)
	}
	if _, err := c.ProxyNets(); err != nil {
		return err
	}
	switch c.LogFormat {
	case "json", "text":
	default:
		return fmt.Errorf("log_format: %q is not json or text", c.LogFormat)
	}
	switch c.LogLevel {
	case "debug", "info", "warn", "error":
	default:
		return fmt.Errorf("log_level: %q is not debug, info, warn or error", c.LogLevel)
	}
	return nil
}

// ProxyNets parses TrustedProxies.
func (c Config) ProxyNets() ([]*net.IPNet, error) {
	var nets []*net.IPNet
	for _, part := range strings.Split(c.TrustedProxies, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		if ip := net.ParseIP(part); ip != nil {
			bits := 128
			if v4 := ip.To4(); v4 != nil {
				ip, bits = v4, 32
			}
			nets = append(nets, &net.IPNet{IP: ip, Mask: net.CIDRMask(bits, bits)})
			continue
		}
		_, n, err := net.ParseCIDR(part)
		if err != nil {
			return nil, fmt.Errorf("trusted_proxies: %q is neither an address nor a CIDR", part)
		}
		nets = append(nets, n)
	}
	return nets, nil
}

// Exports are ExportHour and ExportKeep as numbers.
func (c Config) Exports() (hour, keep int) {
	hour, _ = strconv.Atoi(c.ExportHour)
	keep, _ = strconv.Atoi(c.ExportKeep)
	return hour, keep
}

// SignInPerMinute is SignInRate as a number.
func (c Config) SignInPerMinute() int {
	n, _ := strconv.Atoi(c.SignInRate)
	return n
}

// InvitesPerHour is InviteRate as a number.
func (c Config) InvitesPerHour() int {
	n, _ := strconv.Atoi(c.InviteRate)
	return n
}

// NightlyBackup reports whether the nightly backup is on.
func (c Config) NightlyBackup() bool { return c.Backup == "on" }

// BackupAt is BackupHour as a number.
func (c Config) BackupAt() int {
	n, _ := strconv.Atoi(c.BackupHour)
	return n
}

// Origin is the scheme and host of BaseURL, as browsers send it.
func (c Config) Origin() string {
	u, _ := url.Parse(c.BaseURL)
	return u.Scheme + "://" + u.Host
}

// ChecksForUpdates reports whether Preston asks for the latest release: never in
// the desktop app's mode, where nothing leaves the computer.
func (c Config) ChecksForUpdates() bool { return c.UpdateCheck == "on" && c.Local != "on" }

// OwnHTTPS reports whether Preston gets and serves its own certificate.
func (c Config) OwnHTTPS() bool { return c.TLSDomain != "" }

// HTTPS reports whether the public URL is https.
func (c Config) HTTPS() bool { return strings.HasPrefix(c.BaseURL, "https://") }

// Redacted returns the config with passwords hidden, for printing.
func (c Config) Redacted() Config {
	c.DatabaseURL = redactURL(c.DatabaseURL)
	c.SMTPURL = redactURL(c.SMTPURL)
	c.IMAPURL = redactURL(c.IMAPURL)
	if c.LocalKey != "" {
		c.LocalKey = "redacted"
	}
	for _, key := range []*string{&c.AskKey, &c.MeaningKey, &c.SpeechKey} {
		if *key != "" {
			*key = "redacted"
		}
	}
	return c
}

// redactURL hides a URL's user name as well as its password: some mail
// services (Postmark) take the same secret token as both.
func redactURL(raw string) string {
	if u, err := url.Parse(raw); err == nil && u.User != nil {
		if _, ok := u.User.Password(); ok {
			u.User = url.UserPassword("redacted", "redacted")
		} else {
			u.User = url.User("redacted")
		}
		return u.String()
	}
	return raw
}

// ImageLinkAddresses are the addresses inside this server's network that
// images put in by their link may be fetched from (image_link_allow).
func (c Config) ImageLinkAddresses() ([]netip.AddrPort, error) {
	var out []netip.AddrPort
	for _, part := range strings.Split(c.ImageLinkAllow, ",") {
		if part = strings.TrimSpace(part); part == "" {
			continue
		}
		ap, err := netip.ParseAddrPort(part)
		if err != nil {
			return nil, fmt.Errorf("image_link_allow: %q is not an IP address and port, such as 192.168.1.10:443", part)
		}
		out = append(out, ap)
	}
	return out, nil
}

// Models are the language models set here, for answers and for what texts mean, and the
// server that turns speech into text.
func (c Config) Models() (answers, meaning, speech llm.Place) {
	// Checked when the settings were read.
	ask, _ := llm.CleanAddress(c.AskURL)
	mean, _ := llm.CleanAddress(c.MeaningURL)
	hear, _ := llm.CleanAddress(c.SpeechURL)
	return llm.Place{Address: ask, Model: c.AskModel, Key: c.AskKey}, llm.Place{Address: mean, Model: c.MeaningModel, Key: c.MeaningKey},
		llm.Place{Address: hear, Model: c.SpeechModel, Key: c.SpeechKey}
}
