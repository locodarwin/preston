-- +goose Up

-- The day that someone's daily note is of, as 2026-12-22, by the date where they were. Null for
-- every other note, and so for all there are.
ALTER TABLE notes ADD COLUMN day TEXT;

-- The IDs of daily notes, and of the subnotebooks they are in, that were deleted for good.
-- They are worked out from the person and the day, and a device may have the old rows still,
-- so none is given again: the next one is (syncer/daily.go).
CREATE TABLE gone_days (
	id          TEXT PRIMARY KEY,
	notebook_id TEXT NOT NULL REFERENCES notebooks (id) ON DELETE CASCADE,
	gone_at     TIMESTAMPTZ NOT NULL
);
CREATE INDEX gone_days_notebook ON gone_days (notebook_id);

-- +goose Down
DROP TABLE gone_days;
ALTER TABLE notes DROP COLUMN day;
