-- +goose Up

-- The day a daily note is of, as 2026-12-22, by the date where its writer was. Null for
-- every other note, and so for all there are.
ALTER TABLE notes ADD COLUMN day TEXT;

-- +goose Down
ALTER TABLE notes DROP COLUMN day;
