-- +goose Up

-- The private address someone emails notes to. The part of it that makes it theirs is kept
-- sealed with the key in the data directory, and found by its SHA-256. senders are the
-- addresses besides their own whose mail makes a note, a JSON list. No row, no address.
CREATE TABLE inbound_addresses (
	user_id    TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
	token      TEXT NOT NULL,
	token_hash TEXT NOT NULL UNIQUE,
	senders    TEXT NOT NULL DEFAULT '[]',
	created_at TIMESTAMPTZ NOT NULL
);

-- What became of the mail to it in the last month: for the person to see, for how much one
-- address takes in a day, and so that the same message makes one note. partial says that
-- something of the message is not in its note, so the mail is not deleted.
CREATE TABLE inbound_mail (
	id           TEXT PRIMARY KEY,
	user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
	note_id      TEXT,
	from_address TEXT NOT NULL,
	subject      TEXT NOT NULL,
	outcome      TEXT NOT NULL,
	size         BIGINT NOT NULL,
	partial      BOOLEAN NOT NULL DEFAULT FALSE,
	received_at  TIMESTAMPTZ NOT NULL
);
CREATE INDEX inbound_mail_by_user ON inbound_mail (user_id, received_at);

-- +goose Down
DROP TABLE inbound_mail;
DROP TABLE inbound_addresses;
