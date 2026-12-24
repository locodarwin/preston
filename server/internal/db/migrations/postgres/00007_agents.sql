-- +goose Up

-- A bot is a user of its own, so that what it did has its name and picture for as long as
-- the work is there. bot_of is whose it is: it can do nothing that they can't. It has no
-- memberships, and its address is nobody's. bot_off_at is since when it is switched off.
ALTER TABLE users ADD COLUMN bot_of TEXT;
ALTER TABLE users ADD COLUMN bot_off_at TIMESTAMPTZ;
CREATE INDEX users_bot_of ON users (bot_of);

-- What an API token or a bot reaches of a notebook. kind is subnotebook, for the one
-- subnotebook_id names, 'unfiled' for the person's own Unfiled, 'shared' for what belongs to
-- the notebook itself (templates and Notebook Files), or 'all' for the whole notebook, later
-- subnotebooks too. A token's whole notebooks are in api_token_notebooks.
CREATE TABLE agent_places (
	token_id       TEXT REFERENCES api_tokens (id) ON DELETE CASCADE,
	bot_id         TEXT REFERENCES users (id) ON DELETE CASCADE,
	notebook_id    TEXT NOT NULL REFERENCES notebooks (id) ON DELETE CASCADE,
	kind           TEXT NOT NULL,
	subnotebook_id TEXT NOT NULL DEFAULT ''
);
CREATE INDEX agent_places_token ON agent_places (token_id);
CREATE INDEX agent_places_bot ON agent_places (bot_id);
CREATE INDEX agent_places_notebook ON agent_places (notebook_id);

-- What an agent or a rule did in one go, for its person to undo: actor_id is who it shows
-- as, and run_key is what the agent calls the run, if anything. kept is what an undo left,
-- since someone had changed it.
CREATE TABLE agent_runs (
	id         TEXT PRIMARY KEY,
	user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
	actor_id   TEXT NOT NULL,
	token_id   TEXT,
	rule_id    TEXT,
	name       TEXT NOT NULL,
	run_key    TEXT NOT NULL DEFAULT '',
	started_at TIMESTAMPTZ NOT NULL,
	last_at    TIMESTAMPTZ NOT NULL,
	undone_at  TIMESTAMPTZ,
	kept       TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX agent_runs_user ON agent_runs (user_id, last_at);

-- What a run changed: each row it touched once, with those of its fields as they were
-- before and as the run left them, by which an undo tells what has changed since. note_id
-- is the note the row is or hangs off.
CREATE TABLE agent_changes (
	run_id      TEXT NOT NULL REFERENCES agent_runs (id) ON DELETE CASCADE,
	seq         BIGINT NOT NULL,
	notebook_id TEXT NOT NULL REFERENCES notebooks (id) ON DELETE CASCADE,
	entity      TEXT NOT NULL,
	entity_id   TEXT NOT NULL,
	note_id     TEXT,
	made        BOOLEAN NOT NULL,
	was         TEXT NOT NULL,
	became      TEXT NOT NULL,
	PRIMARY KEY (run_id, seq)
);
CREATE INDEX agent_changes_row ON agent_changes (run_id, entity_id);
CREATE INDEX agent_changes_notebook ON agent_changes (notebook_id);

-- What happens by itself to a person's notes, such as "a note tagged recipe goes to
-- Recipes". event is tag, place, unfiled or template, action is move, unfile, tag or pin,
-- and the values are what each is about: a tag, a subnotebook's ID, a template's ID, or
-- nothing for the others.
CREATE TABLE rules (
	id           TEXT PRIMARY KEY,
	notebook_id  TEXT NOT NULL REFERENCES notebooks (id) ON DELETE CASCADE,
	user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
	event        TEXT NOT NULL,
	event_value  TEXT NOT NULL,
	action       TEXT NOT NULL,
	action_value TEXT NOT NULL DEFAULT '',
	enabled      BOOLEAN NOT NULL DEFAULT TRUE,
	created_at   TIMESTAMPTZ NOT NULL,
	updated_at   TIMESTAMPTZ NOT NULL
);
CREATE INDEX rules_user ON rules (user_id, notebook_id);

-- +goose Down
DROP TABLE rules;
DROP TABLE agent_changes;
DROP TABLE agent_runs;
DROP TABLE agent_places;
DROP INDEX users_bot_of;
ALTER TABLE users DROP COLUMN bot_off_at;
ALTER TABLE users DROP COLUMN bot_of;
