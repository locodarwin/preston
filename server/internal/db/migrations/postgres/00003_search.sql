-- +goose Up

-- Who last changed a note: its title, text, tags, fields or place. For the notes there are,
-- the last one who is known to have written in it, or else whoever made it.
ALTER TABLE notes ADD COLUMN changed_by TEXT REFERENCES users (id) ON DELETE SET NULL;
UPDATE notes SET changed_by = COALESCE(
    (SELECT v.actor_id FROM note_versions v WHERE v.note_id = notes.id AND v.actor_id IS NOT NULL ORDER BY v.created_at DESC, v.id DESC LIMIT 1),
    created_by);

-- What someone searches for again and again, under a name of theirs: nobody else sees
-- it. query is what they typed, as they typed it. filters is what they picked beside
-- that, as JSON, with IDs, so that a new name of a subnotebook changes nothing.
CREATE TABLE saved_searches (
    id         TEXT PRIMARY KEY,
    notebook_id TEXT NOT NULL REFERENCES notebooks (id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    query      TEXT NOT NULL DEFAULT '',
    filters    TEXT NOT NULL DEFAULT '[]',
    sort_key   TEXT NOT NULL,
    deleted_at TIMESTAMPTZ,
    clocks     TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX saved_searches_user ON saved_searches (user_id, notebook_id);

-- +goose Down
DROP TABLE saved_searches;
ALTER TABLE notes DROP COLUMN changed_by;
