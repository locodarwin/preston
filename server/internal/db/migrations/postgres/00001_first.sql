-- +goose Up
-- Preston's whole schema. Column order and types match the SQLite
-- migration exactly, so both dialects generate the same Go types.
--
-- Synced rows are the tables from series to library_themes. Each carries
-- clocks: a JSON map from field name to the HLC of the write that set it,
-- which is how concurrent edits are merged. A delete is the deleted_at
-- field like any other, so it syncs too.

-- Instance

-- Instance-wide settings the server makes or an admin changes, such as the
-- instance ID and the sync epoch.
CREATE TABLE instance_setting (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);

-- Work done outside a request: sending email, delivering notifications.
-- A runner claims a due job by setting locked_until, so two runners never
-- take the same one; a job that keeps failing stops after six attempts
-- with its last error kept.
CREATE TABLE jobs (
    id           TEXT PRIMARY KEY,
    kind         TEXT NOT NULL,
    payload      TEXT NOT NULL,
    run_at       TIMESTAMPTZ NOT NULL,
    attempts     BIGINT NOT NULL DEFAULT 0,
    last_error   TEXT,
    locked_until TIMESTAMPTZ,
    done_at      TIMESTAMPTZ,
    created_at   TIMESTAMPTZ NOT NULL
);
CREATE INDEX jobs_due ON jobs (done_at, run_at);

-- Accounts

-- A deleted account's row stays, emptied and named "Deleted user", so what
-- the person wrote in shared libraries keeps an author; deleted_at marks
-- it. avatar is the key of a square picture in the attachments folder,
-- unique so that a key names one person; null shows their initials.
CREATE TABLE users (
    id                TEXT PRIMARY KEY,
    email             TEXT NOT NULL UNIQUE,
    name              TEXT NOT NULL,
    is_instance_admin BOOLEAN NOT NULL DEFAULT FALSE,
    settings          TEXT NOT NULL DEFAULT '{}',
    created_at        TIMESTAMPTZ NOT NULL,
    updated_at        TIMESTAMPTZ NOT NULL,
    deleted_at        TIMESTAMPTZ,
    avatar            TEXT
);
CREATE UNIQUE INDEX users_avatar ON users (avatar);

-- A passkey's full WebAuthn credential is kept as JSON, so upgrades of the
-- WebAuthn package that add fields need no migration.
CREATE TABLE passkeys (
    id            TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    credential_id BYTEA NOT NULL UNIQUE,
    credential    TEXT NOT NULL,
    name          TEXT NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL,
    last_used_at  TIMESTAMPTZ
);
CREATE INDEX passkeys_user ON passkeys (user_id);

-- The browser holds the token; only its SHA-256 is stored. ip is the
-- client address the session was last used from. method is how it was
-- signed in (passkey, magic_link, setup, invite), so what needs a recent
-- sign-in can ask for a passkey from an account that has one. ends_at is
-- when it ends at the latest, however it is used: a sign-in with the
-- organization ends 7 days after it.
CREATE TABLE sessions (
    id           TEXT PRIMARY KEY,
    token_hash   TEXT NOT NULL UNIQUE,
    user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    user_agent   TEXT NOT NULL,
    created_at   TIMESTAMPTZ NOT NULL,
    last_seen_at TIMESTAMPTZ NOT NULL,
    expires_at   TIMESTAMPTZ NOT NULL,
    revoked_at   TIMESTAMPTZ,
    ip           TEXT NOT NULL DEFAULT '',
    method       TEXT NOT NULL DEFAULT '',
    ends_at      TIMESTAMPTZ
);
CREATE INDEX sessions_user ON sessions (user_id);

-- A sign-in link asked for from a browser that holds the account's device
-- cookie keeps that cookie's hash in device_hash. Each such browser has an
-- allowance of links of its own, apart from the links anyone else asks for
-- the address (device_hash empty), so a stranger asking over and over can't
-- use up the person's.
CREATE TABLE magic_links (
    token_hash  TEXT PRIMARY KEY,
    email       TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL,
    expires_at  TIMESTAMPTZ NOT NULL,
    used_at     TIMESTAMPTZ,
    device_hash TEXT NOT NULL DEFAULT ''
);
CREATE INDEX magic_links_email ON magic_links (email, created_at);

-- Server-side state between the two halves of a WebAuthn ceremony.
CREATE TABLE webauthn_challenges (
    id         TEXT PRIMARY KEY,
    user_id    TEXT REFERENCES users (id) ON DELETE CASCADE,
    kind       TEXT NOT NULL,
    data       TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL
);

-- What happened to an account that its owner should be able to see:
-- sign-ins (method says how; new_device when the browser had not signed in
-- to this account before), accepted invitations, passkeys added and
-- removed, devices signed out, and admin rights given or taken. detail
-- depends on the kind: the library, the passkey's name, the signed-out
-- device's user agent, the admin's name. ip and user_agent are the
-- request's that caused it. Kept for a year.
CREATE TABLE security_events (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    kind       TEXT NOT NULL,
    method     TEXT NOT NULL DEFAULT '',
    new_device BOOLEAN NOT NULL DEFAULT FALSE,
    detail     TEXT NOT NULL DEFAULT '',
    ip         TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX security_events_user ON security_events (user_id, id);
CREATE INDEX security_events_created ON security_events (created_at);

-- Browsers an account has signed in from. The browser keeps a random token
-- in a long-lived cookie (preston_device), shared by everyone who signs in
-- on it; only its SHA-256 is stored, per account, so a sign-in from a
-- browser the account has not used before can be told apart.
CREATE TABLE known_devices (
    user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    device_hash  TEXT NOT NULL,
    created_at   TIMESTAMPTZ NOT NULL,
    last_seen_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (user_id, device_hash)
);

-- People's own themes: each a validated theme document (compact JSON) that
-- overrides one of the built-in themes. The name is kept beside the body
-- for listing; the body holds it too.
CREATE TABLE user_themes (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    body       TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX user_themes_user ON user_themes (user_id);

-- A change of email address waiting for its new address to confirm it.
-- Only the hash of the link's token is kept. A newer request ends the older
-- ones (expires_at moves to the moment of the newer one), and rows stay a
-- day after they expire so the hourly limit can count them. session_id is
-- the session that asked: the change goes through only while it lasts.
CREATE TABLE email_changes (
    token_hash TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    email      TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at    TIMESTAMPTZ,
    session_id TEXT
);
CREATE INDEX email_changes_user ON email_changes (user_id, created_at);

-- Signing in to the desktop app through the person's own browser: a code
-- the signed-in browser hands to the app, good once, for a few minutes, and
-- only with the secret whose hash it was asked for with. ends_at goes to
-- the session made from it.
CREATE TABLE desktop_codes (
    code_hash  TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    challenge  TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    ends_at    TIMESTAMPTZ
);

-- What a person can use as their second step after the email link: an
-- authenticator app (kind app: secret is its TOTP key, sealed with the data
-- directory's key, and last_step the newest 30-second step a code was taken
-- for, so no code works twice) or a security key (kind key: a WebAuthn
-- credential kept as JSON, as passkeys are).
CREATE TABLE second_steps (
    id            TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    kind          TEXT NOT NULL,
    name          TEXT NOT NULL,
    secret        TEXT NOT NULL DEFAULT '',
    last_step     BIGINT NOT NULL DEFAULT 0,
    credential_id BYTEA UNIQUE,
    credential    TEXT NOT NULL DEFAULT '',
    created_at    TIMESTAMPTZ NOT NULL,
    last_used_at  TIMESTAMPTZ
);
CREATE INDEX second_steps_user ON second_steps (user_id);

-- Recovery codes: ten at a time, each works once; only a hash is kept.
CREATE TABLE recovery_codes (
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    code_hash  TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    used_at    TIMESTAMPTZ,
    PRIMARY KEY (user_id, code_hash)
);

-- Between an email link and the second step: the browser holds the token in
-- a cookie only the second step's endpoints read; only its SHA-256 is
-- stored. It lasts minutes, works once and grants nothing else; tries
-- counts the codes given for it.
CREATE TABLE sign_in_steps (
    token_hash TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    tries      BIGINT NOT NULL DEFAULT 0
);

-- When someone's days to set up a second step began, once this Preston
-- requires one of them, and when an admin last reminded them.
CREATE TABLE second_step_due (
    user_id     TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    since       TIMESTAMPTZ NOT NULL,
    reminded_at TIMESTAMPTZ
);

-- When an admin or the server's command last reset someone's second step.
-- Until they set up a new one, or add a passkey after it, an email link
-- signs them in without a step: passkeys from before don't count as one.
-- ends_at is when the reset ends, fixed as it is made: the days to set one
-- up if this Preston required a second step of the person then, otherwise 14.
CREATE TABLE second_step_resets (
    user_id  TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    reset_at TIMESTAMPTZ NOT NULL,
    ends_at  TIMESTAMPTZ
);

-- Codes refused at the second step, across every stage: failed counts those
-- since the day's window began (since), at most 30 a day, and in_a_row
-- those since the last that worked, so the person is emailed after five.
CREATE TABLE second_step_failures (
    user_id  TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    since    TIMESTAMPTZ NOT NULL,
    failed   BIGINT NOT NULL DEFAULT 0,
    in_a_row BIGINT NOT NULL DEFAULT 0
);

-- Codes tried at sign-in with an app's code, by the address typed, with or
-- without an account there, so every address is answered with the same work.
-- Each try is counted before its code is checked, and a code that works
-- takes its count back: failed is those in the day since since, at most 30,
-- and in_a_row those since the last that worked, at most 5, which hold back
-- tries made in a burst. Apart from the second step's count, so a stranger
-- running out of tries here never closes the email link. Rows go a day
-- after their window began.
CREATE TABLE app_code_tries (
    email    TEXT PRIMARY KEY,
    since    TIMESTAMPTZ NOT NULL,
    failed   BIGINT NOT NULL DEFAULT 0,
    in_a_row BIGINT NOT NULL DEFAULT 0
);

-- Wrong codes at signing in with an app's code, per person, however far
-- apart: wrong_in_a_row counts those since the last that worked, and the
-- fifth pauses the way (paused_at) until they sign in by email link,
-- passkey or the organization's button, or change their address. Tidying
-- leaves it alone, so a few wrong a day still add up.
CREATE TABLE app_code_people (
    user_id        TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    wrong_in_a_row BIGINT NOT NULL DEFAULT 0,
    paused_at      TIMESTAMPTZ
);

-- Signing in with an organization's OpenID Connect provider: one row for
-- each sign-in on its way, from leaving Preston for the provider until it
-- comes back. state_hash is the hash of the state sent to the provider,
-- browser_hash the hash of the cookie that ties the sign-in to the browser
-- that began it, nonce and verifier what the ID token and the code are
-- checked with (PKCE), and next the page to go to after. A row is used once
-- (used_at) and lasts minutes. An admin's Try signing in carries the
-- settings being tried, sealed (trial), with user_id the admin and
-- trial_hash the hash of its connection; tried_at and tried_email say it
-- worked and who it signed in, which saving them asks for.
CREATE TABLE oidc_signins (
    state_hash   TEXT PRIMARY KEY,
    browser_hash TEXT NOT NULL,
    nonce        TEXT NOT NULL,
    verifier     TEXT NOT NULL,
    next         TEXT NOT NULL DEFAULT '',
    trial        TEXT NOT NULL DEFAULT '',
    trial_hash   TEXT NOT NULL DEFAULT '',
    user_id      TEXT REFERENCES users (id) ON DELETE CASCADE,
    created_at   TIMESTAMPTZ NOT NULL,
    expires_at   TIMESTAMPTZ NOT NULL,
    used_at      TIMESTAMPTZ,
    tried_at     TIMESTAMPTZ,
    tried_email  TEXT NOT NULL DEFAULT ''
);
CREATE INDEX oidc_signins_tries ON oidc_signins (user_id, trial_hash);
CREATE INDEX oidc_signins_created ON oidc_signins (created_at);

-- Which account at the organization's provider each account here is linked
-- to: the provider's own name for the person (subject, the ID token's sub),
-- under the connection it came through (issuer and client ID, since some
-- providers give each app its own subjects). The first organization sign-in
-- to an account links it, and from then on only that subject signs in to
-- it, so an email address alone never decides who someone is. An account
-- has one link per connection, and a subject is linked to one account. An
-- admin removes a link to let another subject in.
CREATE TABLE oidc_links (
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    issuer     TEXT NOT NULL,
    client_id  TEXT NOT NULL,
    subject    TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (user_id, issuer, client_id)
);
CREATE UNIQUE INDEX oidc_links_subject ON oidc_links (issuer, client_id, subject);

-- Libraries

-- Each library numbers its own changes. A write increments change_seq
-- inside its transaction, holding the row lock until commit, so sequence
-- order is commit order and a client pulling "after N" can never miss a
-- change. log_floor is the highest change number compacted away so far: a
-- device that has pulled less than that bootstraps again.
CREATE TABLE libraries (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    slug        TEXT NOT NULL UNIQUE,
    is_personal BOOLEAN NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL,
    deleted_at  TIMESTAMPTZ,
    change_seq  BIGINT NOT NULL DEFAULT 0,
    log_floor   BIGINT NOT NULL DEFAULT 0
);

-- A member's devices load the library afresh when their access to its
-- projects changes (a guest given or denied a project, a role to or from
-- guest): a pull from before reset_seq answers 410, so a device that was
-- offline at the time hears of it too. Changing access raises the library's
-- change number and stores it here.
CREATE TABLE memberships (
    library_id TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    role       TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    reset_seq  BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (library_id, user_id)
);
CREATE INDEX memberships_user ON memberships (user_id);

-- An invitation to one book names it in project_id, with what the person is
-- to be there in book_role; role is then guest.
CREATE TABLE invites (
    id          TEXT PRIMARY KEY,
    library_id  TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    email       TEXT NOT NULL,
    role        TEXT NOT NULL,
    token_hash  TEXT NOT NULL UNIQUE,
    invited_by  TEXT NOT NULL REFERENCES users (id),
    created_at  TIMESTAMPTZ NOT NULL,
    expires_at  TIMESTAMPTZ NOT NULL,
    accepted_at TIMESTAMPTZ,
    revoked_at  TIMESTAMPTZ,
    project_id  TEXT,
    book_role   TEXT
);
CREATE INDEX invites_library ON invites (library_id);

-- Personal API tokens: a person's way in for a script or another app. Only
-- the token's SHA-256 is kept. all_libraries reaches every library the
-- person is in, now and later; otherwise the libraries listed in
-- api_token_libraries, which its owner can change without a new secret.
CREATE TABLE api_tokens (
    id            TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name          TEXT NOT NULL,
    token_hash    TEXT NOT NULL UNIQUE,
    can_write     BOOLEAN NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL,
    expires_at    TIMESTAMPTZ,
    last_used_at  TIMESTAMPTZ,
    revoked_at    TIMESTAMPTZ,
    all_libraries BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE INDEX api_tokens_user ON api_tokens (user_id, created_at);

CREATE TABLE api_token_libraries (
    token_id   TEXT NOT NULL REFERENCES api_tokens (id) ON DELETE CASCADE,
    library_id TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    PRIMARY KEY (token_id, library_id)
);
CREATE INDEX api_token_libraries_library ON api_token_libraries (library_id);

-- Books

-- An optional group of projects. Members see it, guests never do.
CREATE TABLE series (
    id          TEXT PRIMARY KEY,
    library_id  TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    sort_key    TEXT NOT NULL,
    deleted_at  TIMESTAMPTZ,
    clocks      TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL
);
CREATE INDEX series_library ON series (library_id);

-- One piece of work. series_number is text, so "2.5" works. A project whose
-- series is purged stands on its own. owner_id is whose it is, and private
-- hides it from everyone in the library who is not in it (authz.InBook).
CREATE TABLE projects (
    id            TEXT PRIMARY KEY,
    library_id    TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    name          TEXT NOT NULL,
    subtitle      TEXT NOT NULL DEFAULT '',
    author_name   TEXT NOT NULL DEFAULT '',
    type          TEXT NOT NULL,
    status        TEXT NOT NULL DEFAULT 'drafting',
    language      TEXT NOT NULL DEFAULT 'en-US',
    description   TEXT NOT NULL DEFAULT '',
    color         TEXT NOT NULL DEFAULT 'blue',
    series_id     TEXT REFERENCES series (id) ON DELETE SET NULL,
    series_number TEXT NOT NULL DEFAULT '',
    sort_key      TEXT NOT NULL,
    archived_at   TIMESTAMPTZ,
    owner_id      TEXT REFERENCES users (id) ON DELETE SET NULL,
    private       BOOLEAN NOT NULL DEFAULT FALSE,
    deleted_at    TIMESTAMPTZ,
    clocks        TEXT NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL,
    updated_at    TIMESTAMPTZ NOT NULL
);
CREATE INDEX projects_library ON projects (library_id);
CREATE INDEX projects_series ON projects (series_id);

-- Who was given a role in a project (co_author, editor, commenter, reader).
-- Its owner is in owner_id, and the library's members need none here.
CREATE TABLE project_people (
    project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    role       TEXT NOT NULL,
    added_by   TEXT REFERENCES users (id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (project_id, user_id)
);
CREATE INDEX project_people_user ON project_people (user_id);

-- A project's parts, chapters, scenes, and front and back matter: one tree,
-- at most six deep. body is the section's live document rendered as
-- Markdown; the document itself is section_updates.
CREATE TABLE sections (
    id         TEXT PRIMARY KEY,
    library_id TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    parent_id  TEXT REFERENCES sections (id) ON DELETE CASCADE,
    kind       TEXT NOT NULL,
    role       TEXT NOT NULL DEFAULT '',
    title      TEXT NOT NULL DEFAULT '',
    synopsis   TEXT NOT NULL DEFAULT '',
    body       TEXT NOT NULL DEFAULT '',
    numbered   BOOLEAN NOT NULL DEFAULT TRUE,
    included   BOOLEAN NOT NULL DEFAULT TRUE,
    sort_key   TEXT NOT NULL,
    deleted_at TIMESTAMPTZ,
    clocks     TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX sections_library ON sections (library_id);
CREATE INDEX sections_project ON sections (project_id);
CREATE INDEX sections_parent ON sections (parent_id);

-- Live documents: each row is one Yjs update to a section's body, as
-- base64. Rows are never changed, only deleted when the server merges a
-- document's rows into one.
CREATE TABLE section_updates (
    id         TEXT PRIMARY KEY,
    library_id TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    section_id TEXT NOT NULL REFERENCES sections (id) ON DELETE CASCADE,
    data       TEXT NOT NULL,
    deleted_at TIMESTAMPTZ,
    clocks     TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX section_updates_section ON section_updates (section_id);

-- Pages

-- A tree of pages: a project's or a series' bible or notes. At most one of
-- each kind for each, since a space's ID is made from its owner's and its
-- kind. A project's story bible that became its series' bible names that in
-- moved_to_id: its pages went there, and pages still sent for it follow.
CREATE TABLE spaces (
    id          TEXT PRIMARY KEY,
    library_id  TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    kind        TEXT NOT NULL,
    project_id  TEXT REFERENCES projects (id) ON DELETE CASCADE,
    series_id   TEXT REFERENCES series (id) ON DELETE CASCADE,
    name        TEXT NOT NULL DEFAULT '',
    moved_to_id TEXT REFERENCES spaces (id) ON DELETE SET NULL,
    deleted_at  TIMESTAMPTZ,
    clocks      TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL,
    CHECK ((project_id IS NULL) <> (series_id IS NULL))
);
CREATE INDEX spaces_library ON spaces (library_id);
CREATE INDEX spaces_project ON spaces (project_id);
CREATE INDEX spaces_series ON spaces (series_id);
CREATE INDEX spaces_moved_to ON spaces (moved_to_id);

-- Another project or series that uses a bible too. It shows the bible to
-- nobody who could not see it already.
CREATE TABLE space_links (
    id         TEXT PRIMARY KEY,
    library_id TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    space_id   TEXT NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
    project_id TEXT REFERENCES projects (id) ON DELETE CASCADE,
    series_id  TEXT REFERENCES series (id) ON DELETE CASCADE,
    deleted_at TIMESTAMPTZ,
    clocks     TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    CHECK ((project_id IS NULL) <> (series_id IS NULL))
);
CREATE INDEX space_links_library ON space_links (library_id);
CREATE INDEX space_links_space ON space_links (space_id);

-- What a new page can start from: fields, as a JSON list, and Markdown. The
-- pages made from it keep what they have when it changes or goes.
CREATE TABLE page_templates (
    id         TEXT PRIMARY KEY,
    library_id TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    color      TEXT NOT NULL DEFAULT 'blue',
    recognized BOOLEAN NOT NULL DEFAULT FALSE,
    fields     TEXT NOT NULL DEFAULT '[]',
    body       TEXT NOT NULL DEFAULT '',
    sort_key   TEXT NOT NULL,
    deleted_at TIMESTAMPTZ,
    clocks     TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX page_templates_library ON page_templates (library_id);

-- Free-form pages, each in a space, whose project or series says who sees
-- it. A page with a parent is in its parent's space. body is the page's
-- live document rendered as Markdown; the document itself is page_updates.
-- While locked_by names someone, nobody changes the page, moves it, deletes
-- it or comments on it until it is unlocked: a guard against accidents,
-- which anyone who may edit the page may lift. aliases is a JSON list of
-- other names; recognized null follows the template. picture_id names one of
-- the page's own attachments and holds no reference, since those rows
-- reference this one.
CREATE TABLE pages (
    id          TEXT PRIMARY KEY,
    library_id  TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    space_id    TEXT NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
    parent_id   TEXT REFERENCES pages (id) ON DELETE CASCADE,
    template_id TEXT REFERENCES page_templates (id) ON DELETE SET NULL,
    title       TEXT NOT NULL DEFAULT '',
    body        TEXT NOT NULL DEFAULT '',
    aliases     TEXT NOT NULL DEFAULT '[]',
    recognized  BOOLEAN,
    picture_id  TEXT,
    sort_key    TEXT NOT NULL,
    deleted_at  TIMESTAMPTZ,
    clocks      TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL,
    locked_by   TEXT REFERENCES users (id) ON DELETE SET NULL,
    locked_at   TIMESTAMPTZ
);
CREATE INDEX pages_library ON pages (library_id);
CREATE INDEX pages_space ON pages (space_id);
CREATE INDEX pages_parent ON pages (parent_id);
CREATE INDEX pages_template ON pages (template_id);

-- A field on a page, a row each, so that two people filling in different
-- ones keep both. field_id names a template's field, which the row's ID is
-- then made from, with the page; a field of the page's own has none. name
-- and kind are the row's own, so it reads the same whatever becomes of the
-- template.
CREATE TABLE page_fields (
    id         TEXT PRIMARY KEY,
    library_id TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    page_id    TEXT NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
    field_id   TEXT,
    name       TEXT NOT NULL,
    kind       TEXT NOT NULL DEFAULT 'short_text',
    value      TEXT NOT NULL DEFAULT '',
    sort_key   TEXT NOT NULL,
    deleted_at TIMESTAMPTZ,
    clocks     TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX page_fields_library ON page_fields (library_id);
CREATE INDEX page_fields_page ON page_fields (page_id);

CREATE TABLE page_updates (
    id         TEXT PRIMARY KEY,
    library_id TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    page_id    TEXT NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
    data       TEXT NOT NULL,
    deleted_at TIMESTAMPTZ,
    clocks     TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX page_updates_page ON page_updates (page_id);

-- Files on a page: the images it shows are among them. Only the server
-- makes these rows, when a file is uploaded; storage_key names its bytes.
CREATE TABLE page_attachments (
    id          TEXT PRIMARY KEY,
    library_id  TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    page_id     TEXT NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
    filename    TEXT NOT NULL,
    mime        TEXT NOT NULL,
    size        BIGINT NOT NULL,
    storage_key TEXT NOT NULL,
    uploaded_by TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    deleted_at  TIMESTAMPTZ,
    clocks      TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL
);
CREATE INDEX page_attachments_page ON page_attachments (page_id);

-- Comments pinned to text in a page: a thread holds where it is pinned and
-- whether it is resolved, which anyone who can comment may change; its
-- comments are their authors' alone.
CREATE TABLE page_threads (
    id          TEXT PRIMARY KEY,
    library_id  TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    page_id     TEXT NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
    created_by  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    quote       TEXT NOT NULL,
    anchor      TEXT NOT NULL DEFAULT '',
    resolved_at TIMESTAMPTZ,
    deleted_at  TIMESTAMPTZ,
    clocks      TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL
);
CREATE INDEX page_threads_page ON page_threads (page_id);

CREATE TABLE page_comments (
    id         TEXT PRIMARY KEY,
    library_id TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    page_id    TEXT NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
    thread_id  TEXT NOT NULL REFERENCES page_threads (id) ON DELETE CASCADE,
    author_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    body       TEXT NOT NULL,
    edited_at  TIMESTAMPTZ,
    deleted_at TIMESTAMPTZ,
    clocks     TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX page_comments_thread ON page_comments (thread_id);
CREATE INDEX page_comments_page ON page_comments (page_id);

-- Drawings in pages: a drawing, which the page's document names, and its
-- shapes, each a row of its own so that people editing different shapes at
-- once keep both.
CREATE TABLE page_drawings (
    id         TEXT PRIMARY KEY,
    library_id TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    page_id    TEXT NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
    name       TEXT NOT NULL DEFAULT '',
    grid       BOOLEAN NOT NULL DEFAULT TRUE,
    snap       BOOLEAN NOT NULL DEFAULT TRUE,
    made_by    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    deleted_at TIMESTAMPTZ,
    clocks     TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX page_drawings_page ON page_drawings (page_id);

-- from_id and to_id name other shapes of the drawing; they hold no
-- reference, so nothing that copies rows has to order a drawing's shapes.
CREATE TABLE drawing_shapes (
    id         TEXT PRIMARY KEY,
    library_id TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    page_id    TEXT NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
    drawing_id TEXT NOT NULL REFERENCES page_drawings (id) ON DELETE CASCADE,
    kind       TEXT NOT NULL,
    box        TEXT NOT NULL,
    points     TEXT,
    text       TEXT NOT NULL DEFAULT '',
    style      TEXT NOT NULL DEFAULT '{}',
    from_id    TEXT,
    to_id      TEXT,
    image_id   TEXT REFERENCES page_attachments (id) ON DELETE SET NULL,
    sort_key   TEXT NOT NULL,
    deleted_at TIMESTAMPTZ,
    clocks     TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX drawing_shapes_drawing ON drawing_shapes (drawing_id);
CREATE INDEX drawing_shapes_page ON drawing_shapes (page_id);

-- Files

-- A library's own folders and files, and each project's, in one tree.
-- project_id null is Library Files, which guests never see; a project's are
-- its Files tab. A folder or file whose folder is purged goes to the top.
CREATE TABLE folders (
    id         TEXT PRIMARY KEY,
    library_id TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    project_id TEXT REFERENCES projects (id) ON DELETE CASCADE,
    parent_id  TEXT REFERENCES folders (id) ON DELETE SET NULL,
    name       TEXT NOT NULL,
    made_by    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    deleted_at TIMESTAMPTZ,
    clocks     TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX folders_library ON folders (library_id);
CREATE INDEX folders_parent ON folders (parent_id);

-- While checked_out_by names someone, only they add versions of the file,
-- delete it or delete its versions, until they check it in or an owner or
-- admin releases it. checked_out_at is when, set by the server.
CREATE TABLE files (
    id             TEXT PRIMARY KEY,
    library_id     TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    project_id     TEXT REFERENCES projects (id) ON DELETE CASCADE,
    folder_id      TEXT REFERENCES folders (id) ON DELETE SET NULL,
    name           TEXT NOT NULL,
    uploaded_by    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    in_text        BOOLEAN NOT NULL DEFAULT FALSE,
    deleted_at     TIMESTAMPTZ,
    clocks         TEXT NOT NULL,
    created_at     TIMESTAMPTZ NOT NULL,
    updated_at     TIMESTAMPTZ NOT NULL,
    checked_out_by TEXT REFERENCES users (id) ON DELETE SET NULL,
    checked_out_at TIMESTAMPTZ
);
CREATE INDEX files_library ON files (library_id);
CREATE INDEX files_folder ON files (folder_id);

-- A file's bytes are its versions, the newest live one its current; old
-- ones stay until deleted.
CREATE TABLE file_versions (
    id          TEXT PRIMARY KEY,
    library_id  TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    file_id     TEXT NOT NULL REFERENCES files (id) ON DELETE CASCADE,
    number      BIGINT NOT NULL,
    mime        TEXT NOT NULL,
    size        BIGINT NOT NULL,
    storage_key TEXT NOT NULL,
    uploaded_by TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    deleted_at  TIMESTAMPTZ,
    clocks      TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL
);
CREATE INDEX file_versions_file ON file_versions (file_id);
CREATE INDEX file_versions_library ON file_versions (library_id);

-- A file a page links to, which shows its newest version. The row's ID is
-- made from the pair, so two devices linking the same one offline make the
-- same row instead of two.
CREATE TABLE page_files (
    id         TEXT PRIMARY KEY,
    library_id TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    page_id    TEXT NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
    file_id    TEXT NOT NULL REFERENCES files (id) ON DELETE CASCADE,
    added_by   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    deleted_at TIMESTAMPTZ,
    clocks     TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX page_files_page ON page_files (page_id);
CREATE INDEX page_files_file ON page_files (file_id);

-- When the holder of a check-out was last reminded of it: one reminder for
-- each check-out, so a check-out made after reminded_at is reminded of
-- again in its turn.
CREATE TABLE file_checkout_reminders (
    file_id     TEXT PRIMARY KEY REFERENCES files (id) ON DELETE CASCADE,
    reminded_at TIMESTAMPTZ NOT NULL
);

-- Jots and words

-- Quick notes, each seen only by whoever wrote it.
CREATE TABLE jots (
    id         TEXT PRIMARY KEY,
    library_id TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    project_id TEXT REFERENCES projects (id) ON DELETE SET NULL,
    created_by TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    body       TEXT NOT NULL,
    sort_key   TEXT NOT NULL,
    deleted_at TIMESTAMPTZ,
    clocks     TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX jots_library ON jots (library_id, created_by);
CREATE INDEX jots_project ON jots (project_id);

-- Words the spell checker accepts, on one person's own list, a project's or
-- a series'. A row's ID is made from its list and its word.
CREATE TABLE dictionary_words (
    id         TEXT PRIMARY KEY,
    library_id TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    user_id    TEXT REFERENCES users (id) ON DELETE CASCADE,
    project_id TEXT REFERENCES projects (id) ON DELETE CASCADE,
    series_id  TEXT REFERENCES series (id) ON DELETE CASCADE,
    word       TEXT NOT NULL,
    ignored    BOOLEAN NOT NULL DEFAULT FALSE,
    deleted_at TIMESTAMPTZ,
    clocks     TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    CHECK (CASE WHEN user_id IS NULL THEN 0 ELSE 1 END + CASE WHEN project_id IS NULL THEN 0 ELSE 1 END
        + CASE WHEN series_id IS NULL THEN 0 ELSE 1 END = 1)
);
CREATE INDEX dictionary_words_library ON dictionary_words (library_id);

-- Themes a library offers its members and guests, never imposes. body is
-- the theme document as JSON (web/src/lib/theme/document.ts), a copy of one
-- of the publisher's own themes; source_id is that theme's id, for Update
-- from my theme. The theme suggested to everyone is the one with the latest
-- suggested_at. Owners and admins change them; everyone sees them.
CREATE TABLE library_themes (
    id           TEXT PRIMARY KEY,
    library_id   TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    name         TEXT NOT NULL,
    body         TEXT NOT NULL,
    source_id    TEXT,
    suggested_at TIMESTAMPTZ,
    published_by TEXT REFERENCES users (id) ON DELETE SET NULL,
    published_at TIMESTAMPTZ,
    sort_key     TEXT NOT NULL,
    deleted_at   TIMESTAMPTZ,
    clocks       TEXT NOT NULL,
    created_at   TIMESTAMPTZ NOT NULL,
    updated_at   TIMESTAMPTZ NOT NULL
);
CREATE INDEX library_themes_library ON library_themes (library_id);

-- Sync

-- One row per accepted op. data maps each field the op changed to its new
-- value and HLC. project_id lets pulls skip what the one pulling can't see: a
-- project, null for members only, * for everyone, or user:<id> for one person.
-- Compacted after 30 days.
CREATE TABLE change_log (
    library_id TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    seq        BIGINT NOT NULL,
    entity     TEXT NOT NULL,
    entity_id  TEXT NOT NULL,
    project_id TEXT,
    data       TEXT NOT NULL,
    actor_id   TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (library_id, seq)
);
CREATE INDEX change_log_created ON change_log (library_id, created_at);

-- Op IDs already applied, so a retried push changes nothing twice.
CREATE TABLE applied_ops (
    op_id      TEXT PRIMARY KEY,
    library_id TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX applied_ops_created ON applied_ops (created_at);

-- What happened to each section (made, renamed, moved, deleted, restored),
-- for its history; kept, unlike the change log. What its text said is in
-- doc_versions.
CREATE TABLE activity (
    id         TEXT PRIMARY KEY,
    library_id TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    section_id TEXT NOT NULL,
    actor_id   TEXT NOT NULL,
    entity     TEXT NOT NULL,
    entity_id  TEXT NOT NULL,
    kind       TEXT NOT NULL,
    data       TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX activity_section ON activity (section_id, created_at);

-- The history of a section's or a page's text: its body after each editing
-- session. A session is one person's edits with no gap of more than five
-- minutes; a body written whole (a restore, a REST write) is a version of
-- its own. actor_id is null for the body it had before its history began.
-- event is locked or unlocked for a page's locks and unlocks, which are
-- kept among its versions with an empty body. Each row belongs to a section
-- or a page, never both, and goes with it.
CREATE TABLE doc_versions (
    id         TEXT PRIMARY KEY,
    library_id TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    section_id TEXT REFERENCES sections (id) ON DELETE CASCADE,
    page_id    TEXT REFERENCES pages (id) ON DELETE CASCADE,
    actor_id   TEXT REFERENCES users (id) ON DELETE SET NULL,
    body       TEXT NOT NULL,
    event      TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    CHECK ((section_id IS NULL) <> (page_id IS NULL))
);
CREATE INDEX doc_versions_section ON doc_versions (section_id, created_at);
CREATE INDEX doc_versions_page ON doc_versions (page_id, created_at);

-- The links a section's or a page's body holds to sections and pages, one
-- row per document and target, kept by the server whenever the body is
-- written. target is what the link names (section or page). Renaming one
-- reads this to find the documents whose links take the new name. Each row
-- names its document in section_id or page_id, never both, and goes with it.
CREATE TABLE doc_links (
    library_id TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    section_id TEXT REFERENCES sections (id) ON DELETE CASCADE,
    page_id    TEXT REFERENCES pages (id) ON DELETE CASCADE,
    target     TEXT NOT NULL,
    target_id  TEXT NOT NULL,
    CHECK ((section_id IS NULL) <> (page_id IS NULL))
);
CREATE UNIQUE INDEX doc_links_section ON doc_links (section_id, target, target_id);
CREATE UNIQUE INDEX doc_links_page ON doc_links (page_id, target, target_id);
CREATE INDEX doc_links_target ON doc_links (target_id);

-- Notifications

-- in_app is false for a notification the person turned off in the app but
-- still gets by email: the row records the delivery. One about a thread or
-- a file leads to it, and goes with it.
CREATE TABLE notifications (
    id             TEXT PRIMARY KEY,
    user_id        TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    library_id     TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    kind           TEXT NOT NULL,
    actor_id       TEXT REFERENCES users (id) ON DELETE SET NULL,
    title          TEXT NOT NULL,
    body           TEXT NOT NULL,
    in_app         BOOLEAN NOT NULL,
    created_at     TIMESTAMPTZ NOT NULL,
    read_at        TIMESTAMPTZ,
    emailed_at     TIMESTAMPTZ,
    page_thread_id TEXT REFERENCES page_threads (id) ON DELETE CASCADE,
    file_id        TEXT REFERENCES files (id) ON DELETE CASCADE
);
CREATE INDEX notifications_user ON notifications (user_id, created_at);

-- +goose Down
DROP TABLE notifications;
DROP TABLE doc_links;
DROP TABLE doc_versions;
DROP TABLE activity;
DROP TABLE applied_ops;
DROP TABLE change_log;
DROP TABLE library_themes;
DROP TABLE dictionary_words;
DROP TABLE jots;
DROP TABLE file_checkout_reminders;
DROP TABLE page_files;
DROP TABLE file_versions;
DROP TABLE files;
DROP TABLE folders;
DROP TABLE drawing_shapes;
DROP TABLE page_drawings;
DROP TABLE page_comments;
DROP TABLE page_threads;
DROP TABLE page_attachments;
DROP TABLE page_updates;
DROP TABLE page_fields;
DROP TABLE pages;
DROP TABLE page_templates;
DROP TABLE space_links;
DROP TABLE spaces;
DROP TABLE section_updates;
DROP TABLE sections;
DROP TABLE project_people;
DROP TABLE projects;
DROP TABLE series;
DROP TABLE api_token_libraries;
DROP TABLE api_tokens;
DROP TABLE invites;
DROP TABLE memberships;
DROP TABLE libraries;
DROP TABLE oidc_links;
DROP TABLE oidc_signins;
DROP TABLE app_code_people;
DROP TABLE app_code_tries;
DROP TABLE second_step_failures;
DROP TABLE second_step_resets;
DROP TABLE second_step_due;
DROP TABLE sign_in_steps;
DROP TABLE recovery_codes;
DROP TABLE second_steps;
DROP TABLE desktop_codes;
DROP TABLE email_changes;
DROP TABLE user_themes;
DROP TABLE known_devices;
DROP TABLE security_events;
DROP TABLE webauthn_challenges;
DROP TABLE magic_links;
DROP TABLE sessions;
DROP TABLE passkeys;
DROP TABLE users;
DROP TABLE jobs;
DROP TABLE instance_setting;
