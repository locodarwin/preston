-- +goose Up

-- How a subnotebook's notes are listed: by hand (their sort_key, which stays as it is
-- whatever is chosen here), or by name, or by when they were changed or made.
ALTER TABLE subnotebooks ADD COLUMN sort_by TEXT NOT NULL DEFAULT 'hand';

-- What shows beside a subnotebook's or a note's name: the name of one of the app's icons, or
-- an emoji. Empty is the usual one.
ALTER TABLE subnotebooks ADD COLUMN icon TEXT NOT NULL DEFAULT '';
ALTER TABLE notes ADD COLUMN icon TEXT NOT NULL DEFAULT '';

-- When a note was pinned to the top of its list, and when it was put away: out of the lists,
-- with everything in it. Null for every note there is.
ALTER TABLE notes ADD COLUMN pinned_at TIMESTAMPTZ;
ALTER TABLE notes ADD COLUMN archived_at TIMESTAMPTZ;

-- The notes and subnotebooks that someone keeps at hand: nobody else sees which. One row
-- names one of either, which the server sees to. What it names may be gone, or out of their sight, and it then shows
-- nowhere, so it is held to nothing here.
CREATE TABLE favorites (
	id             TEXT PRIMARY KEY,
	notebook_id    TEXT NOT NULL REFERENCES notebooks (id) ON DELETE CASCADE,
	user_id        TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
	note_id        TEXT,
	subnotebook_id TEXT,
	sort_key       TEXT NOT NULL,
	deleted_at     TIMESTAMPTZ,
	clocks         TEXT NOT NULL,
	created_at     TIMESTAMPTZ NOT NULL,
	updated_at     TIMESTAMPTZ NOT NULL
);
CREATE INDEX favorites_user ON favorites (user_id, notebook_id);

-- +goose Down
DROP TABLE favorites;
ALTER TABLE notes DROP COLUMN archived_at;
ALTER TABLE notes DROP COLUMN pinned_at;
ALTER TABLE notes DROP COLUMN icon;
ALTER TABLE subnotebooks DROP COLUMN icon;
ALTER TABLE subnotebooks DROP COLUMN sort_by;
