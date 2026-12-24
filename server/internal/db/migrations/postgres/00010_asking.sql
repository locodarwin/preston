-- +goose Up

-- Whether what is in a notebook may be sent to the language model's address that this
-- Preston's admin set, and what only one person sees: their Unfiled, and the private
-- subnotebooks they own. id is the notebook's or the person's, and one of the other two says
-- which it is. address is where they were told it goes: with another address set, it is off
-- until they turn it on again.
CREATE TABLE asking_consents (
	id          TEXT PRIMARY KEY,
	notebook_id TEXT REFERENCES notebooks (id) ON DELETE CASCADE,
	user_id     TEXT REFERENCES users (id) ON DELETE CASCADE,
	address     TEXT NOT NULL,
	given_by    TEXT NOT NULL,
	created_at  TIMESTAMPTZ NOT NULL
);

-- What notes mean, for finding them by it. Both tables hold only what is made again from the
-- notes: losing them loses nothing.
--
-- A passage is a piece of a note's text, the place-th of it, kept as a hash of its words and
-- what they mean, as the model says it: whole numbers from -127 to 127, a byte each.
CREATE TABLE note_passages (
	note_id TEXT NOT NULL REFERENCES notes (id) ON DELETE CASCADE,
	place   BIGINT NOT NULL,
	hash    TEXT NOT NULL,
	vector  BYTEA NOT NULL,
	PRIMARY KEY (note_id, place)
);

-- What the passages of a note were made from: the note as it was changed at note_changed, by
-- a model.
CREATE TABLE note_readings (
	note_id      TEXT PRIMARY KEY REFERENCES notes (id) ON DELETE CASCADE,
	model        TEXT NOT NULL,
	note_changed TIMESTAMPTZ NOT NULL,
	read_at      TIMESTAMPTZ NOT NULL
);

-- Which notes changed since is asked every minute. SQLite has an index for it, so as not to
-- read their texts. Here long texts are kept apart from the rows, and there is no need.

-- +goose Down
DROP TABLE note_readings;
DROP TABLE note_passages;
DROP TABLE asking_consents;
