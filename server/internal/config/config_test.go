package config

import (
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func env(m map[string]string) func(string) string {
	return func(k string) string { return m[k] }
}

func TestDefaults(t *testing.T) {
	cfg, err := Load("serve", nil, env(nil))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Listen != "127.0.0.1:8094" || cfg.LogFormat != "json" {
		t.Errorf("unexpected defaults: %+v", cfg)
	}
	// Nothing outside is asked for anything unless someone turns it on.
	if cfg.ChecksForUpdates() || cfg.SMTPURL != "" || cfg.TLSDomain != "" {
		t.Errorf("a default reaches outside: %+v", cfg)
	}
	if want := "sqlite://" + filepath.Join("data", "preston.db"); cfg.DatabaseURL != want {
		t.Errorf("DatabaseURL = %q, want %q", cfg.DatabaseURL, want)
	}
}

func TestPrecedence(t *testing.T) {
	file := filepath.Join(t.TempDir(), "preston.toml")
	if err := os.WriteFile(file, []byte("listen = \":7000\"\nlog_level = \"debug\"\nlog_format = \"text\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := Load("serve",
		[]string{"--config", file, "--listen", ":9000"},
		env(map[string]string{"PRESTON_LISTEN": ":8000", "PRESTON_LOG_LEVEL": "warn"}))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Listen != ":9000" {
		t.Errorf("flag should beat env and file: Listen = %q", cfg.Listen)
	}
	if cfg.LogLevel != "warn" {
		t.Errorf("env should beat file: LogLevel = %q", cfg.LogLevel)
	}
	if cfg.LogFormat != "text" {
		t.Errorf("file should beat default: LogFormat = %q", cfg.LogFormat)
	}
}

func TestConfigFileFromEnv(t *testing.T) {
	file := filepath.Join(t.TempDir(), "preston.toml")
	if err := os.WriteFile(file, []byte("data_dir = \"/srv/preston\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := Load("serve", nil, env(map[string]string{"PRESTON_CONFIG": file}))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.DatabaseURL != "sqlite://"+filepath.Join("/srv/preston", "preston.db") {
		t.Errorf("DatabaseURL = %q", cfg.DatabaseURL)
	}
	if cfg.BackupDir != filepath.Join("/srv/preston", "backups") || !cfg.NightlyBackup() || cfg.BackupAt() != 3 {
		t.Errorf("backups: dir %q, nightly %v at %d", cfg.BackupDir, cfg.NightlyBackup(), cfg.BackupAt())
	}
}

func TestUnknownFileSetting(t *testing.T) {
	file := filepath.Join(t.TempDir(), "preston.toml")
	if err := os.WriteFile(file, []byte("listne = \":7000\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err := Load("serve", []string{"--config", file}, env(nil))
	if err == nil || !strings.Contains(err.Error(), "listne") {
		t.Errorf("want an error naming the misspelled key, got %v", err)
	}
}

func TestValidate(t *testing.T) {
	cases := map[string]func(*Config){
		"sub-path base URL":  func(c *Config) { c.BaseURL = "https://example.com/pm" },
		"relative base URL":  func(c *Config) { c.BaseURL = "example.com" },
		"unknown database":   func(c *Config) { c.DatabaseURL = "mysql://x" },
		"unknown log format": func(c *Config) { c.LogFormat = "xml" },
		"unknown log level":  func(c *Config) { c.LogLevel = "trace" },
		"empty listen":       func(c *Config) { c.Listen = "" },
		"bad proxy CIDR":     func(c *Config) { c.TrustedProxies = "10.0.0.0/8, nope" },
		"zero sign-in rate":  func(c *Config) { c.SignInRate = "0" },
		"backup maybe":       func(c *Config) { c.Backup = "maybe" },
		"backup hour 24":     func(c *Config) { c.BackupHour = "24" },
		"export hour 24":     func(c *Config) { c.ExportHour = "24" },
		"no exports kept":    func(c *Config) { c.ExportKeep = "0" },
		"backup at noonish":  func(c *Config) { c.BackupHour = "noon" },
		"a mailbox alone":    func(c *Config) { c.IMAPURL = "imaps://a:b@example.com" },
		"addresses alone":    func(c *Config) { c.InboundAddress = "{token}@example.com" },
		"web for a mailbox":  func(c *Config) { c.IMAPURL, c.InboundAddress = "https://a:b@example.com", "{token}@example.com" },
		"mailbox, no user":   func(c *Config) { c.IMAPURL, c.InboundAddress = "imaps://example.com", "{token}@example.com" },
		"mailbox in clear": func(c *Config) {
			c.IMAPURL, c.InboundAddress = "imap://a:b@example.com?tls=none", "{token}@example.com"
		},
		"one address": func(c *Config) { c.IMAPURL, c.InboundAddress = "imaps://a:b@example.com", "preston@example.com" },
		"token in domain": func(c *Config) {
			c.IMAPURL, c.InboundAddress = "imaps://a:b@example.com", "preston@{token}.example.com"
		},
		"never looked in": func(c *Config) { c.IMAPPoll = "0" },
		"mail moved":      func(c *Config) { c.IMAPAfter = "move" },
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			cfg := Defaults()
			cfg.DatabaseURL = "sqlite://data/preston.db"
			mutate(&cfg)
			if err := cfg.Validate(); err == nil {
				t.Error("want an error")
			}
		})
	}
	cfg := Defaults()
	cfg.DatabaseURL = "postgres://u:p@localhost/preston"
	cfg.BaseURL = "https://preston.example.com/"
	cfg.IMAPURL, cfg.InboundAddress = "imaps://a%40example.com:b@example.com:993/INBOX", "preston+{token}@example.com"
	if err := cfg.Validate(); err != nil {
		t.Errorf("valid config rejected: %v", err)
	}
}

// An address alone, as the log's warning gives it, is that one machine.
func TestProxyNetsTakeAddresses(t *testing.T) {
	cfg := Defaults()
	cfg.TrustedProxies = "172.18.0.5, fd00::7 ,10.0.0.0/8"
	nets, err := cfg.ProxyNets()
	if err != nil {
		t.Fatal(err)
	}
	if len(nets) != 3 {
		t.Fatalf("got %d networks, want 3", len(nets))
	}
	for addr, want := range map[string]bool{
		"172.18.0.5": true, "172.18.0.6": false, "fd00::7": true, "fd00::8": false,
		"10.1.2.3": true, "::ffff:172.18.0.5": true,
	} {
		ip := net.ParseIP(addr)
		got := false
		for _, n := range nets {
			got = got || n.Contains(ip)
		}
		if got != want {
			t.Errorf("%s trusted = %v, want %v", addr, got, want)
		}
	}
}

func TestRedacted(t *testing.T) {
	cfg := Defaults()
	cfg.DatabaseURL = "postgres://preston:secret@db/preston"
	// Postmark's token is the user name and the password both.
	cfg.SMTPURL = "smtp://tok3n:tok3n@mail.example.com:587"
	cfg.AskKey, cfg.MeaningKey = "sk-ask", "sk-meaning"
	r := cfg.Redacted()
	if r.AskKey != "redacted" || r.MeaningKey != "redacted" {
		t.Errorf("a language model's key is shown: %q %q", r.AskKey, r.MeaningKey)
	}
	if strings.Contains(r.DatabaseURL, "secret") || strings.Contains(r.SMTPURL, "tok3n") {
		t.Errorf("secret not redacted: %s %s", r.DatabaseURL, r.SMTPURL)
	}
	cfg.IMAPURL = "imaps://preston%40example.com:hunter2@imap.example.com:993/INBOX"
	if r := cfg.Redacted(); strings.Contains(r.IMAPURL, "hunter2") || !strings.Contains(r.IMAPURL, "imap.example.com") {
		t.Errorf("imap_url = %s", r.IMAPURL)
	}
	if !strings.Contains(r.SMTPURL, "@mail.example.com:587") {
		t.Errorf("the host went too: %s", r.SMTPURL)
	}
}

func TestDerivedMailFrom(t *testing.T) {
	cfg, err := Load("serve", []string{"--base-url", "https://preston.example.com"}, env(nil))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.MailFrom != "Preston <preston@preston.example.com>" {
		t.Errorf("MailFrom = %q", cfg.MailFrom)
	}
	if cfg.Origin() != "https://preston.example.com" || !cfg.HTTPS() {
		t.Errorf("Origin = %q, HTTPS = %v", cfg.Origin(), cfg.HTTPS())
	}
}

func TestLocalModeStaysOnThisComputer(t *testing.T) {
	good := func() Config {
		c := Defaults()
		c.Local, c.LocalKey = "on", "a-key-long-enough-for-this-test-0123456789"
		c.Listen, c.BaseURL, c.DataDir = "127.0.0.1:8894", "http://127.0.0.1:8894", "/data"
		c.DatabaseURL = "sqlite:///data/preston.db"
		return c
	}
	if err := good().Validate(); err != nil {
		t.Fatalf("on this computer: %v", err)
	}
	for name, change := range map[string]func(*Config){
		"listening everywhere": func(c *Config) { c.Listen = "0.0.0.0:8894" },
		"a public address":     func(c *Config) { c.BaseURL = "https://preston.example.com" },
		"a name, not an IP":    func(c *Config) { c.BaseURL = "http://localhost.example.com:8894" },
		"a short key":          func(c *Config) { c.LocalKey = "short" },
		// Nothing reaches beyond this computer, whatever the environment says.
		"sending email": func(c *Config) { c.SMTPURL = "smtp://mail.example.com:587" },
		"reading email": func(c *Config) {
			c.IMAPURL, c.InboundAddress = "imaps://a:b@example.com", "{token}@example.com"
		},
		"a provider on the inside": func(c *Config) { c.OIDCAllowPrivate = "on" },
	} {
		c := good()
		change(&c)
		if err := c.Validate(); err == nil {
			t.Errorf("%s: no error", name)
		}
	}
}

func TestOwnHTTPS(t *testing.T) {
	cfg, err := Load("serve", nil, env(map[string]string{"PRESTON_TLS_DOMAIN": "preston.example.com", "PRESTON_TLS_EMAIL": "ada@example.com"}))
	if err != nil {
		t.Fatal(err)
	}
	// The address people use is the domain's, and the sender follows it.
	if !cfg.OwnHTTPS() || cfg.BaseURL != "https://preston.example.com" || cfg.MailFrom != "Preston <preston@preston.example.com>" {
		t.Errorf("BaseURL = %q, MailFrom = %q", cfg.BaseURL, cfg.MailFrom)
	}
	if cfg.TLSListen != ":443" || cfg.TLSHTTPListen != ":80" {
		t.Errorf("listen on %q and %q", cfg.TLSListen, cfg.TLSHTTPListen)
	}
	// A base URL given in a file counts as given.
	file := filepath.Join(t.TempDir(), "preston.toml")
	if err := os.WriteFile(file, []byte("base_url = \"https://preston.example.com:443\"\ntls_domain = \"preston.example.com\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if cfg, err := Load("serve", []string{"--config", file}, env(nil)); err != nil || cfg.BaseURL != "https://preston.example.com:443" {
		t.Errorf("from a file: %q, %v", cfg.BaseURL, err)
	}

	bad := []struct {
		env  map[string]string
		want string
	}{
		{map[string]string{"PRESTON_TLS_DOMAIN": "https://preston.example.com"}, "tls_domain"},
		{map[string]string{"PRESTON_TLS_DOMAIN": "Preston.Example.com"}, "tls_domain"},
		{map[string]string{"PRESTON_TLS_DOMAIN": "preston.example.com:443"}, "tls_domain"},
		{map[string]string{"PRESTON_TLS_DOMAIN": "localhost"}, "tls_domain"},
		{map[string]string{"PRESTON_TLS_DOMAIN": "192.168.1.5"}, "tls_domain"},
		{map[string]string{"PRESTON_TLS_DOMAIN": "preston.example.com", "PRESTON_BASE_URL": "https://other.example.com"}, "base_url"},
		{map[string]string{"PRESTON_TLS_DOMAIN": "preston.example.com", "PRESTON_BASE_URL": "http://preston.example.com"}, "base_url"},
		{map[string]string{"PRESTON_TLS_DOMAIN": "preston.example.com", "PRESTON_BASE_URL": "https://preston.example.com:8443"}, "base_url"},
		{map[string]string{"PRESTON_TLS_DOMAIN": "preston.example.com", "PRESTON_TLS_EMAIL": "not an address"}, "tls_email"},
		{map[string]string{"PRESTON_TLS_DOMAIN": "preston.example.com", "PRESTON_TLS_CA": "http://ca.example.com/dir"}, "tls_ca"},
		{map[string]string{"PRESTON_TLS_DOMAIN": "preston.example.com", "PRESTON_TLS_LISTEN": "443"}, "tls_listen"},
		{map[string]string{"PRESTON_TLS_DOMAIN": "preston.example.com", "PRESTON_TLS_HTTP_LISTEN": ":443"}, "must not be the same"},
	}
	for _, c := range bad {
		if _, err := Load("serve", nil, env(c.env)); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%v: err = %v, want one about %s", c.env, err, c.want)
		}
	}

	// The desktop app's mode gets no certificate.
	_, err = Load("serve", nil, env(map[string]string{
		"PRESTON_LOCAL": "on", "PRESTON_LOCAL_KEY": strings.Repeat("k", 32), "PRESTON_LISTEN": "127.0.0.1:8894",
		"PRESTON_BASE_URL": "http://127.0.0.1:8894", "PRESTON_TLS_DOMAIN": "preston.example.com",
	}))
	if err == nil || !strings.Contains(err.Error(), "tls_domain") {
		t.Errorf("local with a domain: %v", err)
	}
}

// The update check is off unless turned on, and never on in the desktop
// app's mode.
func TestUpdateCheck(t *testing.T) {
	cfg, err := Load("serve", nil, env(map[string]string{"PRESTON_UPDATE_CHECK": "on"}))
	if err != nil || !cfg.ChecksForUpdates() {
		t.Errorf("turned on: %v, %v", cfg.ChecksForUpdates(), err)
	}
	cfg.Local = "on"
	if cfg.ChecksForUpdates() {
		t.Error("the desktop app's mode asks for updates")
	}
	if _, err := Load("serve", nil, env(map[string]string{"PRESTON_UPDATE_CHECK": "maybe"})); err == nil {
		t.Error("maybe: no error")
	}
}

func TestLanguageModels(t *testing.T) {
	cfg, err := Load("serve", nil, env(map[string]string{"PRESTON_ASK_URL": "nas:11434", "PRESTON_ASK_MODEL": "small"}))
	if err != nil {
		t.Fatal(err)
	}
	if answers, meaning, speech := cfg.Models(); answers.Address != "http://nas:11434/v1" || meaning.Set() || speech.Set() {
		t.Errorf("models %+v, %+v and %+v", answers, meaning, speech)
	}
	for _, bad := range []map[string]string{
		{"PRESTON_ASK_URL": "http://nas/v1"},
		{"PRESTON_MEANING_MODEL": "small"},
		{"PRESTON_SPEECH_URL": "http://nas/v1"},
		{"PRESTON_MEANING_URL": "ftp://nas", "PRESTON_MEANING_MODEL": "small"},
	} {
		if _, err := Load("serve", nil, env(bad)); err == nil {
			t.Errorf("%v was taken", bad)
		}
	}
}
