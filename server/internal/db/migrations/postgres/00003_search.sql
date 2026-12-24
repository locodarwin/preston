-- +goose Up

-- Who last changed a note: its title, text, tags, fields or place. For the notes there are,
-- the last one who is known to have written in it or changed its tags, or else whoever made
-- it. One who only locked it has not changed it. A version is of one stretch of writing,
-- which two people's may overlap: the one that ended last counts.
ALTER TABLE notes ADD COLUMN changed_by TEXT REFERENCES users (id) ON DELETE SET NULL;
UPDATE notes SET changed_by = COALESCE(
    (SELECT v.actor_id FROM note_versions v
     WHERE v.note_id = notes.id AND v.actor_id IS NOT NULL AND v.event IN ('', 'tagged')
     ORDER BY v.updated_at DESC, v.id DESC LIMIT 1),
    created_by);

-- Devices that have a copy hear of it as of any change. They take who made a note for the
-- last one until they are told otherwise, so only the notes where that is wrong are sent.
-- The clock is older than any edit's.
INSERT INTO change_log (notebook_id, seq, entity, entity_id, scope, note_id, moved, data, actor_id, created_at)
SELECT n.notebook_id, b.change_seq + ROW_NUMBER() OVER (PARTITION BY n.notebook_id ORDER BY n.id),
    'note', n.id, COALESCE(n.subnotebook_id, 'user:' || n.unfiled_by), n.id, FALSE,
    '{"fields":{"changed_by":"' || n.changed_by || '"},"clocks":{"changed_by":"0000000000000-0000-server"}}',
    n.changed_by, CURRENT_TIMESTAMP
FROM notes n JOIN notebooks b ON b.id = n.notebook_id
WHERE n.changed_by <> n.created_by;
UPDATE notebooks SET change_seq = (SELECT MAX(c.seq) FROM change_log c WHERE c.notebook_id = notebooks.id)
WHERE change_seq < (SELECT MAX(c.seq) FROM change_log c WHERE c.notebook_id = notebooks.id);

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
