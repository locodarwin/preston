-- +goose Up

-- What someone called a version of a note, such as "Before the rewrite". One with a name is
-- never thinned out. Empty for every version there is.
ALTER TABLE note_versions ADD COLUMN name TEXT NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE note_versions DROP COLUMN name;
