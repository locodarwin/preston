-- +goose Up

-- Nothing is answered from the notes any more, nor found by what it means: only voice notes
-- are sent anywhere, to be turned into text. What notes meant goes, and it was made from them.
DROP TABLE note_readings;
DROP TABLE note_passages;

-- Who turned that on was asked about a language model, and not about voice notes alone. They
-- are asked again. The address and key of the model go too, if there is no speech server.
DELETE FROM asking_consents;
DELETE FROM instance_setting WHERE key = 'asking' AND value NOT LIKE '%"speech":{"address":"http%';

-- +goose Down
CREATE TABLE note_passages (
	note_id TEXT NOT NULL REFERENCES notes (id) ON DELETE CASCADE,
	place   BIGINT NOT NULL,
	hash    TEXT NOT NULL,
	vector  BYTEA NOT NULL,
	PRIMARY KEY (note_id, place)
);
CREATE TABLE note_readings (
	note_id      TEXT PRIMARY KEY REFERENCES notes (id) ON DELETE CASCADE,
	model        TEXT NOT NULL,
	note_changed TIMESTAMPTZ NOT NULL,
	read_at      TIMESTAMPTZ NOT NULL
);
