-- +goose Up
-- Drafts: a whole book as it was at one moment, under a name. The draft
-- itself is a synced row, whose name, note and deleted_at change like any
-- other row's. What is in it never does: nothing updates draft_sections or
-- draft_texts, and both go only with the draft or its project. book is what
-- its title page said then, as JSON. automatic marks one the server made
-- just before it restored another. asked is the ID a device gave for such a
-- draft where the book was as the last of them has it, so that the last was
-- given instead: it is not the row's to sync.
CREATE TABLE drafts (
    id         TEXT PRIMARY KEY,
    library_id TEXT NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    note       TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    made_at    TIMESTAMPTZ NOT NULL,
    words      BIGINT NOT NULL,
    sections   BIGINT NOT NULL,
    book       TEXT NOT NULL,
    automatic  BOOLEAN NOT NULL DEFAULT FALSE,
    asked      TEXT NOT NULL DEFAULT '',
    deleted_at TIMESTAMPTZ,
    clocks     TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX drafts_library ON drafts (library_id);
CREATE INDEX drafts_project ON drafts (project_id);

-- The texts of a project's drafts as Markdown, and their sections' synopses,
-- each kept once however many drafts have it. hash is its SHA-256 in hex, and
-- words how many it has. One that no draft has, sent by a device whose draft
-- never followed, goes a day later.
CREATE TABLE draft_texts (
    project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    hash       TEXT NOT NULL,
    body       TEXT NOT NULL,
    words      BIGINT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (project_id, hash)
);

-- The sections of a draft, in reading order. section_id is the section's own
-- ID, which may be gone since, so it refers to nothing. A draft can't name a
-- text that is not there. trashed marks one that was in the trash, which only
-- a draft made before a restore has: the restore was about to write over it.
CREATE TABLE draft_sections (
    draft_id      TEXT NOT NULL REFERENCES drafts (id) ON DELETE CASCADE,
    section_id    TEXT NOT NULL,
    project_id    TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    parent_id     TEXT,
    position      BIGINT NOT NULL,
    kind          TEXT NOT NULL,
    role          TEXT NOT NULL,
    title         TEXT NOT NULL,
    synopsis_hash TEXT NOT NULL,
    numbered      BOOLEAN NOT NULL,
    included      BOOLEAN NOT NULL,
    sort_key      TEXT NOT NULL,
    text_hash     TEXT NOT NULL,
    trashed       BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (draft_id, section_id),
    FOREIGN KEY (project_id, text_hash) REFERENCES draft_texts (project_id, hash),
    FOREIGN KEY (project_id, synopsis_hash) REFERENCES draft_texts (project_id, hash)
);
CREATE INDEX draft_sections_text ON draft_sections (project_id, text_hash);
CREATE INDEX draft_sections_synopsis ON draft_sections (project_id, synopsis_hash);

-- The file versions the texts name as pictures. shown is whether the file was
-- a picture of the book's text when a draft with it was made: naming a file
-- in a text by itself shows it to nobody. While a draft shows one, neither it
-- nor its file leaves the trash for good. It refers to no file: a text may
-- name any address.
CREATE TABLE draft_pictures (
    project_id TEXT NOT NULL,
    hash       TEXT NOT NULL,
    version_id TEXT NOT NULL,
    shown      BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (project_id, hash, version_id),
    FOREIGN KEY (project_id, hash) REFERENCES draft_texts (project_id, hash) ON DELETE CASCADE
);
CREATE INDEX draft_pictures_version ON draft_pictures (version_id);

-- +goose Down
DROP TABLE draft_pictures;
DROP TABLE draft_sections;
DROP TABLE draft_texts;
DROP TABLE drafts;
