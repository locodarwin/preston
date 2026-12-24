-- +goose Up

-- A note's tags, as a JSON list of words, each at most once whatever its case.
-- A tag is only its name here: there is no table of them. `house/roof` is a
-- tag inside `house`. Notes from before there were tags have none.
ALTER TABLE notes ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';

-- +goose Down
ALTER TABLE notes DROP COLUMN tags;
