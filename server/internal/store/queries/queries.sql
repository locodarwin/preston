-- One query file for both dialects. Parameters use sqlc.arg() so the SQL
-- is the same for SQLite and Postgres; keep to syntax both understand.
-- Times passed in are always UTC (see store.Now), which keeps SQLite's text
-- timestamps comparable.

-- name: GetInstanceSetting :one
SELECT value FROM instance_setting WHERE key = sqlc.arg(key);

-- name: UpsertInstanceSetting :exec
INSERT INTO instance_setting (key, value, updated_at)
VALUES (sqlc.arg(key), sqlc.arg(value), sqlc.arg(updated_at))
ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;

-- name: InsertInstanceSettingIfAbsent :exec
INSERT INTO instance_setting (key, value, updated_at)
VALUES (sqlc.arg(key), sqlc.arg(value), sqlc.arg(updated_at))
ON CONFLICT (key) DO NOTHING;

-- name: DeleteInstanceSetting :exec
DELETE FROM instance_setting WHERE key = sqlc.arg(key);

-- ReplaceInstanceSetting changes a setting only if it still holds what was
-- read, and says whether it did: a write made from a stale read loses.
-- Users

-- name: CreateUser :exec
INSERT INTO users (id, email, name, is_instance_admin, settings, created_at, updated_at)
VALUES (sqlc.arg(id), sqlc.arg(email), sqlc.arg(name), sqlc.arg(is_instance_admin), '{}', sqlc.arg(now), sqlc.arg(now));

-- name: GetUser :one
SELECT * FROM users WHERE id = sqlc.arg(id);

-- name: GetUserByEmail :one
-- A bot's address is nobody's, so it finds none.
SELECT * FROM users WHERE email = sqlc.arg(email) AND bot_of IS NULL;

-- name: CountUsers :one
SELECT COUNT(*) FROM users WHERE bot_of IS NULL;

-- name: UpdateUserName :exec
UPDATE users SET name = sqlc.arg(name), updated_at = sqlc.arg(now) WHERE id = sqlc.arg(id);

-- name: SetUserAvatar :exec
-- Null removes the picture.
UPDATE users SET avatar = sqlc.narg(avatar), updated_at = sqlc.arg(now) WHERE id = sqlc.arg(id);

-- name: GetAvatarOwner :one
SELECT id FROM users WHERE avatar = sqlc.arg(avatar) AND deleted_at IS NULL;

-- name: LockUser :exec
-- Holds the user's row until the transaction ends, so a read-modify-write
-- of their settings cannot interleave with another on Postgres. SQLite
-- transactions are serialized already.
UPDATE users SET updated_at = updated_at WHERE id = sqlc.arg(id);

-- name: UpdateUserSettings :exec
UPDATE users SET settings = sqlc.arg(settings), updated_at = sqlc.arg(now) WHERE id = sqlc.arg(id);

-- name: ListUsers :many
SELECT * FROM users ORDER BY id;

-- name: ListLiveUsers :many
-- Everyone with an account, deleted accounts and bots left out, by name.
SELECT * FROM users WHERE deleted_at IS NULL AND bot_of IS NULL ORDER BY name, id;

-- name: LockInstanceAdmins :exec
-- Holds every admin's row until the transaction ends, so two admins
-- taking each other's rights at once on Postgres cannot leave none: the
-- second waits, then counts again. SQLite transactions are serialized
-- already.
UPDATE users SET is_instance_admin = is_instance_admin WHERE is_instance_admin;

-- name: SetInstanceAdmin :exec
UPDATE users SET is_instance_admin = sqlc.arg(is_instance_admin), updated_at = sqlc.arg(now) WHERE id = sqlc.arg(id);

-- Passkeys

-- name: CreatePasskey :exec
INSERT INTO passkeys (id, user_id, credential_id, credential, name, created_at)
VALUES (sqlc.arg(id), sqlc.arg(user_id), sqlc.arg(credential_id), sqlc.arg(credential), sqlc.arg(name), sqlc.arg(now));

-- name: ListPasskeys :many
SELECT * FROM passkeys WHERE user_id = sqlc.arg(user_id) ORDER BY created_at;

-- name: GetPasskeyByCredentialID :one
SELECT * FROM passkeys WHERE credential_id = sqlc.arg(credential_id);

-- name: UpdatePasskeyAfterLogin :exec
UPDATE passkeys SET credential = sqlc.arg(credential), last_used_at = sqlc.arg(now) WHERE id = sqlc.arg(id);

-- name: RenamePasskey :execrows
UPDATE passkeys SET name = sqlc.arg(name) WHERE id = sqlc.arg(id) AND user_id = sqlc.arg(user_id);

-- name: DeletePasskey :execrows
DELETE FROM passkeys WHERE id = sqlc.arg(id) AND user_id = sqlc.arg(user_id);

-- Sessions

-- name: CreateSession :exec
INSERT INTO sessions (id, token_hash, user_id, user_agent, created_at, last_seen_at, expires_at, ip, method, ends_at)
VALUES (sqlc.arg(id), sqlc.arg(token_hash), sqlc.arg(user_id), sqlc.arg(user_agent), sqlc.arg(now), sqlc.arg(now), sqlc.arg(expires_at), sqlc.arg(ip), sqlc.arg(method), sqlc.arg(ends_at));

-- name: GetActiveSession :one
SELECT * FROM sessions
WHERE token_hash = sqlc.arg(token_hash) AND revoked_at IS NULL AND expires_at > sqlc.arg(now);

-- name: TouchSession :exec
UPDATE sessions SET last_seen_at = sqlc.arg(now), expires_at = sqlc.arg(expires_at), ip = sqlc.arg(ip) WHERE id = sqlc.arg(id);

-- name: ListActiveSessions :many
SELECT * FROM sessions
WHERE user_id = sqlc.arg(user_id) AND revoked_at IS NULL AND expires_at > sqlc.arg(now)
ORDER BY last_seen_at DESC;

-- name: RevokeSession :execrows
UPDATE sessions SET revoked_at = sqlc.arg(now)
WHERE id = sqlc.arg(id) AND user_id = sqlc.arg(user_id) AND revoked_at IS NULL;

-- name: GetUserSession :one
SELECT * FROM sessions WHERE id = sqlc.arg(id) AND user_id = sqlc.arg(user_id);

-- name: RevokeUserSessions :many
-- Signs a user out everywhere, returning the sessions that ended.
UPDATE sessions SET revoked_at = sqlc.arg(now)
WHERE user_id = sqlc.arg(user_id) AND revoked_at IS NULL AND expires_at > sqlc.arg(now)
RETURNING id;

-- name: RevokeUserSessionsByOthers :many
-- Ends a user's sessions made any way but method, except the one keep
-- names, returning the sessions that ended.
UPDATE sessions SET revoked_at = sqlc.arg(now)
WHERE user_id = sqlc.arg(user_id) AND revoked_at IS NULL AND expires_at > sqlc.arg(now)
  AND method <> sqlc.arg(method) AND id <> sqlc.arg(keep)
RETURNING id;

-- name: ListSessionActivity :many
-- Every session still kept, for the admin page's last-active times and
-- counts of signed-in devices.
SELECT user_id, last_seen_at, expires_at, revoked_at FROM sessions;

-- name: RevokeSessionByTokenHash :exec
UPDATE sessions SET revoked_at = sqlc.arg(now) WHERE token_hash = sqlc.arg(token_hash) AND revoked_at IS NULL;

-- Magic links

-- name: CreateMagicLink :exec
INSERT INTO magic_links (token_hash, email, created_at, expires_at, device_hash)
VALUES (sqlc.arg(token_hash), sqlc.arg(email), sqlc.arg(now), sqlc.arg(expires_at), sqlc.arg(device_hash));

-- name: CountRecentMagicLinks :one
-- Links for an address since a time from one browser the account knows
-- (its device cookie's hash), or from anywhere else (''): each has its own
-- allowance.
SELECT COUNT(*) FROM magic_links
WHERE email = sqlc.arg(email) AND created_at > sqlc.arg(since) AND device_hash = sqlc.arg(device_hash);

-- name: IsKnownDevice :one
-- Whether a browser's device cookie (its hash) is one the account signed in with.
SELECT COUNT(*) FROM known_devices WHERE user_id = sqlc.arg(user_id) AND device_hash = sqlc.arg(device_hash);

-- name: EndMagicLinks :exec
-- Ends the unused sign-in links to an address, keeping their rows for the
-- hourly count.
UPDATE magic_links SET expires_at = sqlc.arg(now)
WHERE email = sqlc.arg(email) AND used_at IS NULL AND expires_at > sqlc.arg(now);

-- name: PeekMagicLink :one
-- The address a link signs in to, without spending it.
SELECT email FROM magic_links
WHERE token_hash = sqlc.arg(token_hash) AND used_at IS NULL AND expires_at > sqlc.arg(now);

-- name: UseMagicLink :one
UPDATE magic_links SET used_at = sqlc.arg(now)
WHERE token_hash = sqlc.arg(token_hash) AND used_at IS NULL AND expires_at > sqlc.arg(now)
RETURNING email;

-- Email changes

-- name: CreateEmailChange :exec
INSERT INTO email_changes (token_hash, user_id, email, created_at, expires_at, session_id)
VALUES (sqlc.arg(token_hash), sqlc.arg(user_id), sqlc.arg(email), sqlc.arg(now), sqlc.arg(expires_at), sqlc.narg(session_id));

-- name: CountRecentEmailChanges :one
SELECT COUNT(*) FROM email_changes WHERE user_id = sqlc.arg(user_id) AND created_at > sqlc.arg(since);

-- name: EndEmailChanges :exec
-- Ends a user's open changes, when a newer one replaces them.
UPDATE email_changes SET expires_at = sqlc.arg(now)
WHERE user_id = sqlc.arg(user_id) AND used_at IS NULL AND expires_at > sqlc.arg(now);

-- name: PeekEmailChange :one
-- A change a link would make, without spending it.
SELECT user_id, email, session_id FROM email_changes
WHERE token_hash = sqlc.arg(token_hash) AND used_at IS NULL AND expires_at > sqlc.arg(now);

-- name: UseEmailChange :one
UPDATE email_changes SET used_at = sqlc.arg(now)
WHERE token_hash = sqlc.arg(token_hash) AND used_at IS NULL AND expires_at > sqlc.arg(now)
RETURNING user_id, email, session_id;

-- name: UpdateUserEmail :exec
UPDATE users SET email = sqlc.arg(email), updated_at = sqlc.arg(now) WHERE id = sqlc.arg(id);

-- WebAuthn ceremonies

-- name: CreateChallenge :exec
INSERT INTO webauthn_challenges (id, user_id, kind, data, expires_at)
VALUES (sqlc.arg(id), sqlc.narg(user_id), sqlc.arg(kind), sqlc.arg(data), sqlc.arg(expires_at));

-- name: TakeChallenge :one
DELETE FROM webauthn_challenges
WHERE id = sqlc.arg(id) AND kind = sqlc.arg(kind) AND expires_at > sqlc.arg(now)
RETURNING *;

-- name: PeekChallenge :one
-- A ceremony's server half without spending it: setting up an
-- authenticator app may take a few tries at the code.
SELECT * FROM webauthn_challenges
WHERE id = sqlc.arg(id) AND kind = sqlc.arg(kind) AND expires_at > sqlc.arg(now);

-- Second step

-- name: CreateSecondStep :exec
INSERT INTO second_steps (id, user_id, kind, name, secret, credential_id, credential, created_at)
VALUES (sqlc.arg(id), sqlc.arg(user_id), sqlc.arg(kind), sqlc.arg(name), sqlc.arg(secret), sqlc.arg(credential_id), sqlc.arg(credential), sqlc.arg(now));

-- name: ListSecondSteps :many
SELECT * FROM second_steps WHERE user_id = sqlc.arg(user_id) ORDER BY created_at, id;

-- name: ListAllSecondSteps :many
SELECT user_id, kind FROM second_steps ORDER BY user_id;

-- name: GetSecondStepByCredentialID :one
SELECT * FROM second_steps WHERE credential_id = sqlc.arg(credential_id);

-- TakeAppStep notes the 30-second step a code was taken for, and says
-- whether it was newer than the last one: no code works twice.
-- name: TakeAppStep :execrows
UPDATE second_steps SET last_step = sqlc.arg(step), last_used_at = sqlc.arg(now)
WHERE id = sqlc.arg(id) AND last_step < sqlc.arg(step);

-- name: UpdateKeyAfterUse :exec
UPDATE second_steps SET credential = sqlc.arg(credential), last_used_at = sqlc.arg(now) WHERE id = sqlc.arg(id);

-- name: RenameSecondStep :execrows
UPDATE second_steps SET name = sqlc.arg(name) WHERE id = sqlc.arg(id) AND user_id = sqlc.arg(user_id);

-- name: DeleteSecondStep :execrows
DELETE FROM second_steps WHERE id = sqlc.arg(id) AND user_id = sqlc.arg(user_id);

-- name: DeleteUserSecondSteps :exec
DELETE FROM second_steps WHERE user_id = sqlc.arg(user_id);

-- name: InsertRecoveryCode :exec
INSERT INTO recovery_codes (user_id, code_hash, created_at) VALUES (sqlc.arg(user_id), sqlc.arg(code_hash), sqlc.arg(now));

-- name: ListUnusedRecoveryCodes :many
SELECT code_hash FROM recovery_codes WHERE user_id = sqlc.arg(user_id) AND used_at IS NULL;

-- name: UseRecoveryCode :execrows
UPDATE recovery_codes SET used_at = sqlc.arg(now)
WHERE user_id = sqlc.arg(user_id) AND code_hash = sqlc.arg(code_hash) AND used_at IS NULL;

-- name: CountUnusedRecoveryCodes :many
SELECT user_id, COUNT(*) AS left_count FROM recovery_codes WHERE used_at IS NULL GROUP BY user_id;

-- name: DeleteUserRecoveryCodes :exec
DELETE FROM recovery_codes WHERE user_id = sqlc.arg(user_id);

-- name: CreateSignInStep :exec
INSERT INTO sign_in_steps (token_hash, user_id, created_at, expires_at)
VALUES (sqlc.arg(token_hash), sqlc.arg(user_id), sqlc.arg(now), sqlc.arg(expires_at));

-- name: GetSignInStep :one
SELECT * FROM sign_in_steps WHERE token_hash = sqlc.arg(token_hash) AND expires_at > sqlc.arg(now);

-- TrySignInStep counts one more try at a stage between the email link and
-- the second step, while it lasts and has tries left.
-- name: TrySignInStep :one
UPDATE sign_in_steps SET tries = tries + 1
WHERE token_hash = sqlc.arg(token_hash) AND expires_at > sqlc.arg(now) AND tries < sqlc.arg(max_tries)
RETURNING *;

-- name: TakeSignInStep :execrows
DELETE FROM sign_in_steps WHERE token_hash = sqlc.arg(token_hash);

-- name: DeleteUserSignInSteps :exec
DELETE FROM sign_in_steps WHERE user_id = sqlc.arg(user_id);

-- name: DeleteOldSignInSteps :execrows
DELETE FROM sign_in_steps WHERE expires_at < sqlc.arg(before);

-- name: GetSecondStepDue :one
SELECT * FROM second_step_due WHERE user_id = sqlc.arg(user_id);

-- name: ListSecondStepDue :many
SELECT * FROM second_step_due;

-- name: StartSecondStepDue :exec
INSERT INTO second_step_due (user_id, since) VALUES (sqlc.arg(user_id), sqlc.arg(since))
ON CONFLICT (user_id) DO NOTHING;

-- name: RestartSecondStepDue :exec
INSERT INTO second_step_due (user_id, since) VALUES (sqlc.arg(user_id), sqlc.arg(since))
ON CONFLICT (user_id) DO UPDATE SET since = excluded.since;

-- name: RemindSecondStepDue :exec
UPDATE second_step_due SET reminded_at = sqlc.arg(now) WHERE user_id = sqlc.arg(user_id);

-- name: DeleteAllSecondStepDue :exec
DELETE FROM second_step_due;

-- name: DeleteUserSecondStepDue :exec
DELETE FROM second_step_due WHERE user_id = sqlc.arg(user_id);

-- name: GetSecondStepReset :one
SELECT reset_at, ends_at FROM second_step_resets WHERE user_id = sqlc.arg(user_id);

-- name: SetSecondStepReset :exec
INSERT INTO second_step_resets (user_id, reset_at, ends_at) VALUES (sqlc.arg(user_id), sqlc.arg(reset_at), sqlc.arg(ends_at))
ON CONFLICT (user_id) DO UPDATE SET reset_at = excluded.reset_at, ends_at = excluded.ends_at;

-- name: DeleteUserSecondStepReset :exec
DELETE FROM second_step_resets WHERE user_id = sqlc.arg(user_id);

-- name: GetSecondStepFailures :one
SELECT * FROM second_step_failures WHERE user_id = sqlc.arg(user_id);

-- name: StartSecondStepFailures :exec
INSERT INTO second_step_failures (user_id, since) VALUES (sqlc.arg(user_id), sqlc.arg(now))
ON CONFLICT (user_id) DO NOTHING;

-- FailSecondStep counts a code refused at the second step: a new day's
-- window begins when the last began before window_start.
-- name: FailSecondStep :one
UPDATE second_step_failures SET
    failed = CASE WHEN since < sqlc.arg(window_start) THEN 1 ELSE failed + 1 END,
    since = CASE WHEN since < sqlc.arg(window_start) THEN sqlc.arg(now) ELSE since END,
    in_a_row = in_a_row + 1
WHERE user_id = sqlc.arg(user_id)
RETURNING *;

-- name: ClearSecondStepFailuresInARow :exec
UPDATE second_step_failures SET in_a_row = 0 WHERE user_id = sqlc.arg(user_id);

-- StartAppCodeTries makes an address's count of tries at signing in with
-- an authenticator app's code, or takes the one it has, holding it for the
-- transaction, so tidying can't remove it before TryAppCode.
-- name: StartAppCodeTries :exec
INSERT INTO app_code_tries (email, since) VALUES (sqlc.arg(email), sqlc.arg(now))
ON CONFLICT (email) DO UPDATE SET email = excluded.email;

-- TryAppCode counts a try, before its code is checked, and says the counts
-- with it: one statement, so tries made at once each get a count of their
-- own. A new day's window begins when the last began before window_start.
-- name: TryAppCode :one
UPDATE app_code_tries SET
    failed = CASE WHEN since < sqlc.arg(window_start) THEN 1 ELSE failed + 1 END,
    since = CASE WHEN since < sqlc.arg(window_start) THEN sqlc.arg(now) ELSE since END,
    in_a_row = in_a_row + 1
WHERE email = sqlc.arg(email)
RETURNING failed, in_a_row;

-- AppCodeWorked takes back the count of a try whose code worked, and starts
-- the count in a row again.
-- name: AppCodeWorked :exec
UPDATE app_code_tries SET in_a_row = 0, failed = CASE WHEN failed > 0 THEN failed - 1 ELSE 0 END
WHERE email = sqlc.arg(email);

-- ReopenAppCode starts the count in a row again for an address whose
-- person signed in another way.
-- name: ReopenAppCode :exec
UPDATE app_code_tries SET in_a_row = 0 WHERE email = sqlc.arg(email) AND in_a_row > 0;

-- name: DeleteAppCodeTries :exec
DELETE FROM app_code_tries WHERE email = sqlc.arg(email);

-- DeleteOldAppCodeTries forgets the tries whose day is over.
-- name: DeleteOldAppCodeTries :execrows
DELETE FROM app_code_tries WHERE since < sqlc.arg(before);

-- AppCodeWrong counts a wrong code at signing in with an app's code
-- against the person, and says how many in a row.
-- name: AppCodeWrong :one
INSERT INTO app_code_people (user_id, wrong_in_a_row) VALUES (sqlc.arg(user_id), 1)
ON CONFLICT (user_id) DO UPDATE SET wrong_in_a_row = app_code_people.wrong_in_a_row + 1
RETURNING wrong_in_a_row;

-- name: PauseAppCode :exec
UPDATE app_code_people SET paused_at = sqlc.arg(now) WHERE user_id = sqlc.arg(user_id) AND paused_at IS NULL;

-- AppCodePaused counts 1 when wrong codes paused signing in with an app's
-- code for the person, else 0.
-- name: AppCodePaused :one
SELECT COUNT(*) FROM app_code_people WHERE user_id = sqlc.arg(user_id) AND paused_at IS NOT NULL;

-- TakeAppCodeState forgets the person's wrong codes in a row and any pause,
-- at a sign-in, and says how many there were (no row when none).
-- name: TakeAppCodeState :many
DELETE FROM app_code_people WHERE user_id = sqlc.arg(user_id) RETURNING wrong_in_a_row;

-- DeleteUserAppCodeState forgets the person's wrong codes in a row and any
-- pause: a code that worked, signing in another way, a new address.
-- name: DeleteUserAppCodeState :exec
DELETE FROM app_code_people WHERE user_id = sqlc.arg(user_id);

-- name: DeleteUserSecondStepFailures :exec
DELETE FROM second_step_failures WHERE user_id = sqlc.arg(user_id);

-- Notebooks

-- name: CreateNotebook :exec
INSERT INTO notebooks (id, name, slug, is_personal, created_at, updated_at)
VALUES (sqlc.arg(id), sqlc.arg(name), sqlc.arg(slug), sqlc.arg(is_personal), sqlc.arg(now), sqlc.arg(now));

-- name: GetNotebook :one
SELECT * FROM notebooks WHERE id = sqlc.arg(id) AND deleted_at IS NULL;

-- name: CountNotebooksByID :one
SELECT COUNT(*) FROM notebooks WHERE id = sqlc.arg(id);

-- name: ListNotebooksForUser :many
SELECT w.id, w.name, w.slug, w.is_personal, m.role
FROM notebooks w JOIN memberships m ON m.notebook_id = w.id
WHERE m.user_id = sqlc.arg(user_id) AND w.deleted_at IS NULL
ORDER BY w.is_personal DESC, w.name;

-- name: RenameNotebook :exec
UPDATE notebooks SET name = sqlc.arg(name), updated_at = sqlc.arg(now) WHERE id = sqlc.arg(id);

-- name: DeleteNotebook :exec
UPDATE notebooks SET deleted_at = sqlc.arg(now), updated_at = sqlc.arg(now) WHERE id = sqlc.arg(id);

-- Memberships

-- name: CreateMembership :exec
INSERT INTO memberships (notebook_id, user_id, role, created_at)
VALUES (sqlc.arg(notebook_id), sqlc.arg(user_id), sqlc.arg(role), sqlc.arg(now));

-- name: GetMembership :one
SELECT * FROM memberships WHERE notebook_id = sqlc.arg(notebook_id) AND user_id = sqlc.arg(user_id);

-- name: ListMembers :many
SELECT u.id, u.email, u.name, m.role, m.created_at, u.avatar
FROM memberships m JOIN users u ON u.id = m.user_id
WHERE m.notebook_id = sqlc.arg(notebook_id)
ORDER BY m.created_at;

-- name: CountSharedNotebooks :one
-- How many live notebooks two people are both members of.
SELECT COUNT(*) FROM memberships a
JOIN memberships b ON b.notebook_id = a.notebook_id
JOIN notebooks w ON w.id = a.notebook_id AND w.deleted_at IS NULL
WHERE a.user_id = sqlc.arg(owner_id) AND b.user_id = sqlc.arg(viewer_id);

-- name: ListCoMemberIDs :many
-- Everyone who shares a notebook with a user, the user included.
SELECT DISTINCT b.user_id FROM memberships a
JOIN memberships b ON b.notebook_id = a.notebook_id
WHERE a.user_id = sqlc.arg(user_id);

-- name: CountOwners :one
SELECT COUNT(*) FROM memberships WHERE notebook_id = sqlc.arg(notebook_id) AND role = 'owner';

-- name: UpdateMemberRole :exec
UPDATE memberships SET role = sqlc.arg(role) WHERE notebook_id = sqlc.arg(notebook_id) AND user_id = sqlc.arg(user_id);

-- name: DeleteMembership :exec
DELETE FROM memberships WHERE notebook_id = sqlc.arg(notebook_id) AND user_id = sqlc.arg(user_id);

-- Invites

-- name: CreateInvite :exec
INSERT INTO invites (id, notebook_id, email, role, token_hash, invited_by, created_at, expires_at, subnotebook_id, subnotebook_role)
VALUES (sqlc.arg(id), sqlc.arg(notebook_id), sqlc.arg(email), sqlc.arg(role), sqlc.arg(token_hash), sqlc.arg(invited_by), sqlc.arg(now), sqlc.arg(expires_at),
        sqlc.narg(subnotebook_id), sqlc.narg(subnotebook_role));

-- name: ListPendingInvites :many
SELECT * FROM invites
WHERE notebook_id = sqlc.arg(notebook_id) AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > sqlc.arg(now)
ORDER BY created_at;

-- name: GetPendingInvite :one
-- One to a subnotebook that is in the trash or gone is none.
SELECT i.id, i.notebook_id, i.email, i.role, i.expires_at, i.invited_by, w.name AS notebook_name, u.name AS invited_by_name,
       i.subnotebook_id, i.subnotebook_role, p.name AS subnotebook_name
FROM invites i
JOIN notebooks w ON w.id = i.notebook_id
JOIN users u ON u.id = i.invited_by
LEFT JOIN subnotebooks p ON p.id = i.subnotebook_id AND p.notebook_id = i.notebook_id AND p.deleted_at IS NULL
WHERE (i.subnotebook_id IS NULL OR p.id IS NOT NULL) AND i.token_hash = sqlc.arg(token_hash) AND i.accepted_at IS NULL AND i.revoked_at IS NULL
  AND i.expires_at > sqlc.arg(now) AND w.deleted_at IS NULL;

-- name: AcceptInvite :execrows
UPDATE invites SET accepted_at = sqlc.arg(now) WHERE id = sqlc.arg(id) AND accepted_at IS NULL AND revoked_at IS NULL;

-- name: ListAllPendingInvites :many
-- Every open invitation on the instance, for its admins.
SELECT i.id, i.notebook_id, i.email, i.role, i.created_at, i.expires_at,
       w.name AS notebook_name, u.name AS invited_by_name
FROM invites i
JOIN notebooks w ON w.id = i.notebook_id
JOIN users u ON u.id = i.invited_by
WHERE i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > sqlc.arg(now) AND w.deleted_at IS NULL
ORDER BY i.created_at, i.id;

-- name: RevokeAnyInvite :execrows
UPDATE invites SET revoked_at = sqlc.arg(now)
WHERE id = sqlc.arg(id) AND accepted_at IS NULL AND revoked_at IS NULL;

-- name: RevokeInvitesBy :execrows
-- Ends the open invitations someone sent, as they are signed out everywhere:
-- whoever had their session may have invited themselves.
UPDATE invites SET revoked_at = sqlc.arg(now)
WHERE invited_by = sqlc.arg(invited_by) AND accepted_at IS NULL AND revoked_at IS NULL;

-- name: RevokeInvite :execrows
UPDATE invites SET revoked_at = sqlc.arg(now)
WHERE id = sqlc.arg(id) AND notebook_id = sqlc.arg(notebook_id) AND accepted_at IS NULL AND revoked_at IS NULL;

-- Sync bookkeeping. Synced rows themselves (subnotebooks, notes, files) are
-- read and written by the sync package from its entity table, because
-- merging works field by field across every entity.

-- name: LockNotebook :exec
-- Holds a notebook's row until the transaction ends, so that on Postgres
-- everything that changes what syncs in it takes turns, as SQLite's write
-- transactions do. Take it before any other row: each change numbers itself
-- on this row in the end, and one that held a note until then could wait for
-- good on another that held the notebook and wanted the note.
UPDATE notebooks SET change_seq = change_seq WHERE id = sqlc.arg(id);

-- name: InsertNoteTemplate :exec
-- A built-in note template, made with its notebook.
INSERT INTO note_templates (id, notebook_id, name, color, fields, body, sort_key, clocks, created_at, updated_at)
VALUES (sqlc.arg(id), sqlc.arg(notebook_id), sqlc.arg(name), sqlc.arg(color), sqlc.arg(fields),
        sqlc.arg(body), sqlc.arg(sort_key), sqlc.arg(clocks), sqlc.arg(now), sqlc.arg(now));

-- name: BumpChangeSeq :one
UPDATE notebooks SET change_seq = change_seq + 1 WHERE id = sqlc.arg(id) RETURNING change_seq;

-- name: GetChangeSeq :one
SELECT change_seq FROM notebooks WHERE id = sqlc.arg(id);

-- name: InsertChange :exec
INSERT INTO change_log (notebook_id, seq, entity, entity_id, scope, note_id, moved, data, actor_id, created_at)
VALUES (sqlc.arg(notebook_id), sqlc.arg(seq), sqlc.arg(entity), sqlc.arg(entity_id), sqlc.narg(scope), sqlc.narg(note_id), sqlc.arg(moved),
        sqlc.arg(data), sqlc.arg(actor_id), sqlc.arg(now));

-- name: ListChanges :many
SELECT * FROM change_log
WHERE notebook_id = sqlc.arg(notebook_id) AND seq > sqlc.arg(after)
ORDER BY seq
LIMIT CAST(sqlc.arg(max_rows) AS BIGINT);

-- name: RecordAppliedOp :execrows
INSERT INTO applied_ops (op_id, notebook_id, created_at)
VALUES (sqlc.arg(op_id), sqlc.arg(notebook_id), sqlc.arg(now))
ON CONFLICT (op_id) DO NOTHING;

-- name: GetLogFloor :one
SELECT log_floor FROM notebooks WHERE id = sqlc.arg(id);

-- name: ListAllNotebookIDs :many
-- Every notebook, deleted ones too: compaction covers them all.
SELECT id FROM notebooks ORDER BY id;

-- name: CompactionFloor :one
-- The last change number logged before the cutoff.
SELECT CAST(COALESCE(MAX(seq), 0) AS BIGINT) FROM change_log
WHERE notebook_id = sqlc.arg(notebook_id) AND created_at < sqlc.arg(before);

-- name: RaiseLogFloor :exec
UPDATE notebooks SET log_floor = sqlc.arg(floor)
WHERE id = sqlc.arg(id) AND log_floor < sqlc.arg(floor);

-- name: DeleteChangesThrough :execrows
DELETE FROM change_log WHERE notebook_id = sqlc.arg(notebook_id) AND seq <= sqlc.arg(seq);

-- name: ListChangedScopes :many
-- Whom a stretch of changes is for: each scope in it, once (syncer's scope).
SELECT DISTINCT scope FROM change_log WHERE notebook_id = sqlc.arg(notebook_id) AND seq > sqlc.arg(after) AND seq <= sqlc.arg(up_to);

-- name: DeleteScopeChanges :exec
-- What a notebook's log says of a subnotebook that left it, or of the Unfiled of
-- someone who did.
DELETE FROM change_log WHERE notebook_id = sqlc.arg(notebook_id) AND scope = sqlc.arg(scope);

-- name: DeleteOldAppliedOps :execrows
DELETE FROM applied_ops WHERE created_at < sqlc.arg(before);

-- name: ListSubnotebooksOf :many
-- The subnotebooks of a notebook in which someone's role is not only what the
-- notebook makes them: private ones, their own, and those they were given a
-- role in (internal/access).
SELECT p.id, p.private, p.owner_id, pp.role AS given
FROM subnotebooks p LEFT JOIN subnotebook_people pp ON pp.subnotebook_id = p.id AND pp.user_id = sqlc.arg(user_id)
WHERE p.notebook_id = sqlc.arg(notebook_id) AND (p.private = TRUE OR p.owner_id = sqlc.arg(user_id) OR pp.user_id IS NOT NULL);

-- name: ListSubnotebooks :many
-- One with no sort key was purged, and stays for a picture (syncer/keptpictures.go).
SELECT id, private, owner_id, sort_key FROM subnotebooks WHERE notebook_id = sqlc.arg(notebook_id);

-- name: ListSubnotebookPeople :many
-- Everyone given a role in a subnotebook of a notebook.
SELECT pp.subnotebook_id, pp.user_id, pp.role FROM subnotebook_people pp
WHERE pp.subnotebook_id IN (SELECT p.id FROM subnotebooks p WHERE p.notebook_id = sqlc.arg(notebook_id))
ORDER BY pp.subnotebook_id, pp.user_id;

-- name: ListMemberRoles :many
SELECT user_id, role FROM memberships WHERE notebook_id = sqlc.arg(notebook_id) ORDER BY user_id;

-- name: FirstOwner :one
-- Whoever has owned a notebook the longest.
SELECT user_id FROM memberships WHERE notebook_id = sqlc.arg(notebook_id) AND role = 'owner'
ORDER BY created_at, user_id LIMIT 1;

-- name: ListWorkers :many
-- Everyone who has done something in a notebook that people are shown their
-- name on, and where they would see it: the subnotebook it is in, or for what is
-- in an Unfiled whose that is, who alone may be told; neither for what is the
-- notebook's.
SELECT DISTINCT CAST(COALESCE(w.subnotebook_id, '') AS TEXT) AS subnotebook_id, CAST(COALESCE(w.unfiled_by, '') AS TEXT) AS unfiled_by, CAST(w.user_id AS TEXT) AS user_id FROM (
    SELECT g.subnotebook_id, g.unfiled_by, g.created_by AS user_id FROM notes g WHERE g.notebook_id = sqlc.arg(notebook_id)
    UNION SELECT g.subnotebook_id, g.unfiled_by, g.locked_by FROM notes g WHERE g.notebook_id = sqlc.arg(notebook_id)
    UNION SELECT g.subnotebook_id, g.unfiled_by, g.changed_by FROM notes g WHERE g.notebook_id = sqlc.arg(notebook_id)
    UNION SELECT g.subnotebook_id, g.unfiled_by, v.actor_id FROM note_versions v JOIN notes g ON g.id = v.note_id WHERE v.notebook_id = sqlc.arg(notebook_id)
    UNION SELECT g.subnotebook_id, g.unfiled_by, c.author_id FROM note_comments c JOIN notes g ON g.id = c.note_id WHERE c.notebook_id = sqlc.arg(notebook_id)
    UNION SELECT g.subnotebook_id, g.unfiled_by, t.created_by FROM note_threads t JOIN notes g ON g.id = t.note_id WHERE t.notebook_id = sqlc.arg(notebook_id)
    UNION SELECT g.subnotebook_id, g.unfiled_by, a.uploaded_by FROM note_attachments a JOIN notes g ON g.id = a.note_id WHERE a.notebook_id = sqlc.arg(notebook_id)
    UNION SELECT a.subnotebook_id, NULL, a.actor_id FROM activity a WHERE a.notebook_id = sqlc.arg(notebook_id)
    UNION SELECT f.subnotebook_id, NULL, f.uploaded_by FROM files f WHERE f.notebook_id = sqlc.arg(notebook_id)
    UNION SELECT f.subnotebook_id, NULL, f.checked_out_by FROM files f WHERE f.notebook_id = sqlc.arg(notebook_id)
    UNION SELECT f.subnotebook_id, NULL, v.uploaded_by FROM file_versions v JOIN files f ON f.id = v.file_id WHERE v.notebook_id = sqlc.arg(notebook_id)
) w WHERE w.user_id IS NOT NULL;

-- name: PersonalNotebookOf :one
-- The notebook that is someone's own.
SELECT l.id FROM notebooks l JOIN memberships m ON m.notebook_id = l.id
WHERE m.user_id = sqlc.arg(user_id) AND m.role = 'owner' AND l.is_personal = TRUE AND l.deleted_at IS NULL;

-- name: ListSubnotebooksAdrift :many
-- The subnotebooks of a notebook whose owner is not in it any more, or is a guest
-- there now, who can own a private one only.
SELECT p.id FROM subnotebooks p JOIN notebooks l ON l.id = p.notebook_id
WHERE p.notebook_id = sqlc.arg(notebook_id) AND l.deleted_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.notebook_id = p.notebook_id AND m.user_id = p.owner_id AND (p.private = TRUE OR m.role <> 'guest'))
ORDER BY p.id;

-- name: ListNotebooksAdrift :many
-- The notebooks that have such subnotebooks.
SELECT DISTINCT p.notebook_id FROM subnotebooks p JOIN notebooks l ON l.id = p.notebook_id
WHERE l.deleted_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.notebook_id = p.notebook_id AND m.user_id = p.owner_id AND (p.private = TRUE OR m.role <> 'guest'))
ORDER BY p.notebook_id;

-- name: NextOwner :one
-- Who a private subnotebook goes to when its owner leaves: the editor who is a
-- member of the notebook and has been in the subnotebook the longest.
SELECT pp.user_id FROM subnotebook_people pp JOIN subnotebooks p ON p.id = pp.subnotebook_id
JOIN memberships m ON m.notebook_id = p.notebook_id AND m.user_id = pp.user_id
WHERE pp.subnotebook_id = sqlc.arg(subnotebook_id) AND pp.role = 'editor' AND m.role <> 'guest'
ORDER BY pp.created_at, pp.user_id LIMIT 1;

-- name: ListPrivateSubnotebooksOf :many
-- Someone's private subnotebooks in the notebooks they share, and whether an
-- editor there would take each over from them.
SELECT p.id, p.notebook_id, p.name, p.deleted_at, EXISTS (
    SELECT 1 FROM subnotebook_people pp JOIN memberships m ON m.notebook_id = p.notebook_id AND m.user_id = pp.user_id
    WHERE pp.subnotebook_id = p.id AND pp.role = 'editor' AND m.role <> 'guest' AND pp.user_id <> p.owner_id) AS taken_over
FROM subnotebooks p JOIN notebooks l ON l.id = p.notebook_id
WHERE p.owner_id = sqlc.arg(user_id) AND p.private = TRUE AND p.sort_key <> '' AND l.deleted_at IS NULL
ORDER BY p.name, p.id;

-- name: ListPrivateSubnotebooks :many
SELECT id, owner_id FROM subnotebooks WHERE notebook_id = sqlc.arg(notebook_id) AND private = TRUE ORDER BY id;

-- name: PrivateUse :one
-- How many private subnotebooks a notebook holds, and the bytes in them.
SELECT COUNT(NULLIF(p.sort_key, '')) AS subnotebooks, CAST(COALESCE(SUM(
    COALESCE((SELECT SUM(fv.size) FROM file_versions fv JOIN files f ON f.id = fv.file_id WHERE f.subnotebook_id = p.id), 0)
  + COALESCE((SELECT SUM(a.size) FROM note_attachments a JOIN notes g ON g.id = a.note_id WHERE g.subnotebook_id = p.id), 0)
  + COALESCE((SELECT SUM(octet_length(u.data)) FROM note_updates u JOIN notes g ON g.id = u.note_id WHERE g.subnotebook_id = p.id), 0)
  + COALESCE((SELECT SUM(octet_length(v.body)) FROM note_versions v JOIN notes g ON g.id = v.note_id WHERE g.subnotebook_id = p.id), 0)
), 0) AS BIGINT) AS bytes
FROM subnotebooks p WHERE p.notebook_id = sqlc.arg(notebook_id) AND p.private = TRUE;

-- name: ListSubnotebooksForServer :many
-- Someone's subnotebooks as whoever runs the server is told of them: no names.
SELECT p.id, l.name AS notebook_name, p.private, p.created_at, CAST(
    COALESCE((SELECT SUM(fv.size) FROM file_versions fv JOIN files f ON f.id = fv.file_id WHERE f.subnotebook_id = p.id), 0)
  + COALESCE((SELECT SUM(a.size) FROM note_attachments a JOIN notes g ON g.id = a.note_id WHERE g.subnotebook_id = p.id), 0)
  + COALESCE((SELECT SUM(octet_length(u.data)) FROM note_updates u JOIN notes g ON g.id = u.note_id WHERE g.subnotebook_id = p.id), 0)
  + COALESCE((SELECT SUM(octet_length(v.body)) FROM note_versions v JOIN notes g ON g.id = v.note_id WHERE g.subnotebook_id = p.id), 0)
 AS BIGINT) AS bytes
FROM subnotebooks p JOIN notebooks l ON l.id = p.notebook_id
WHERE p.owner_id = sqlc.arg(user_id) AND p.deleted_at IS NULL AND l.deleted_at IS NULL
ORDER BY l.name, p.created_at, p.id;

-- name: DeleteSubnotebookMembers :exec
-- Takes the notebook's members out of a subnotebook's own list, leaving its guests.
DELETE FROM subnotebook_people WHERE subnotebook_id = sqlc.arg(subnotebook_id) AND user_id IN (
    SELECT m.user_id FROM memberships m JOIN subnotebooks p ON p.notebook_id = m.notebook_id
    WHERE p.id = sqlc.arg(subnotebook_id) AND m.role <> 'guest');

-- name: GetLiveSubnotebookNotebook :one
SELECT notebook_id FROM subnotebooks WHERE id = sqlc.arg(id) AND deleted_at IS NULL;

-- name: GetSubnotebook :one
SELECT id, notebook_id, name, owner_id, private, deleted_at FROM subnotebooks WHERE id = sqlc.arg(id);

-- name: ListSubnotebookGuests :many
-- A notebook's guests, and what each was given in the subnotebook.
SELECT u.id, u.name, u.email, pp.created_at AS shared_at, u.avatar
FROM memberships m
JOIN users u ON u.id = m.user_id
LEFT JOIN subnotebook_people pp ON pp.user_id = m.user_id AND pp.subnotebook_id = sqlc.arg(subnotebook_id)
WHERE m.notebook_id = sqlc.arg(notebook_id) AND m.role = 'guest'
ORDER BY u.name, u.id;

-- name: GivenInSubnotebook :one
SELECT role FROM subnotebook_people WHERE subnotebook_id = sqlc.arg(subnotebook_id) AND user_id = sqlc.arg(user_id);

-- name: PutSubnotebookPerson :exec
INSERT INTO subnotebook_people (subnotebook_id, user_id, role, added_by, created_at)
VALUES (sqlc.arg(subnotebook_id), sqlc.arg(user_id), sqlc.arg(role), sqlc.narg(added_by), sqlc.arg(now))
ON CONFLICT (subnotebook_id, user_id) DO UPDATE SET role = excluded.role, added_by = excluded.added_by;

-- name: DeleteSubnotebookPerson :execrows
DELETE FROM subnotebook_people WHERE subnotebook_id = sqlc.arg(subnotebook_id) AND user_id = sqlc.arg(user_id);

-- name: DeleteMemberSubnotebookAccess :exec
-- A guest who leaves a notebook, or becomes a member of it, takes no
-- subnotebooks of it along, should they be a guest there again.
DELETE FROM subnotebook_people
WHERE user_id = sqlc.arg(user_id)
  AND subnotebook_id IN (SELECT p.id FROM subnotebooks p WHERE p.notebook_id = sqlc.arg(notebook_id));

-- name: DeleteOpenSubnotebookAccess :exec
-- What a guest who becomes a member was given in subnotebooks they now see
-- anyway. A role in a private one is still theirs.
DELETE FROM subnotebook_people
WHERE user_id = sqlc.arg(user_id)
  AND subnotebook_id IN (SELECT p.id FROM subnotebooks p WHERE p.notebook_id = sqlc.arg(notebook_id) AND p.private = FALSE);

-- name: SetMemberResetSeq :exec
UPDATE memberships SET reset_seq = sqlc.arg(reset_seq)
WHERE notebook_id = sqlc.arg(notebook_id) AND user_id = sqlc.arg(user_id);

-- name: ListMemberIDs :many
SELECT user_id FROM memberships WHERE notebook_id = sqlc.arg(notebook_id);

-- name: ListMemberSettings :many
-- Each member's settings, to count who uses each theme the notebook offers.
SELECT u.id, u.settings FROM memberships m JOIN users u ON u.id = m.user_id
WHERE m.notebook_id = sqlc.arg(notebook_id);

-- name: ListNotebookThemeIDs :many
SELECT id FROM notebook_themes WHERE notebook_id = sqlc.arg(notebook_id) AND deleted_at IS NULL;

-- Unfiled: a person's notes in no subnotebook, which nobody else sees.

-- name: ListUnfiledOf :many
-- Every note in someone's Unfiled in a notebook, those in the trash too.
SELECT id FROM notes WHERE notebook_id = sqlc.arg(notebook_id) AND unfiled_by = sqlc.arg(user_id) ORDER BY id;

-- name: ListUnfilers :many
-- Whoever has something in their Unfiled in a notebook.
SELECT DISTINCT CAST(unfiled_by AS TEXT) AS user_id FROM notes WHERE notebook_id = sqlc.arg(notebook_id) AND unfiled_by IS NOT NULL ORDER BY user_id;

-- name: ListUnfiledAdrift :many
-- Whoever has something in their Unfiled in a notebook they are not in any
-- more: it is on its way to their own.
SELECT DISTINCT p.notebook_id, CAST(p.unfiled_by AS TEXT) AS user_id FROM notes p
WHERE p.unfiled_by IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.notebook_id = p.notebook_id AND m.user_id = p.unfiled_by)
ORDER BY p.notebook_id, user_id;

-- Activity: what happened to a subnotebook itself, kept as long as it is.

-- name: InsertActivity :exec
INSERT INTO activity (id, notebook_id, subnotebook_id, actor_id, kind, data, created_at)
VALUES (sqlc.arg(id), sqlc.arg(notebook_id), sqlc.arg(subnotebook_id), sqlc.arg(actor_id), sqlc.arg(kind), sqlc.arg(data), sqlc.arg(now));

-- name: ListActivity :many
SELECT a.id, a.actor_id, COALESCE(u.name, '') AS actor_name, a.kind, a.data, a.created_at
FROM activity a LEFT JOIN users u ON u.id = a.actor_id
WHERE a.notebook_id = sqlc.arg(notebook_id) AND a.subnotebook_id = sqlc.arg(subnotebook_id)
ORDER BY a.created_at DESC, a.id DESC
LIMIT CAST(sqlc.arg(max_rows) AS BIGINT);

-- name: ListStorageKeys :many
SELECT storage_key FROM note_attachments
UNION SELECT storage_key FROM file_versions
UNION SELECT avatar FROM users WHERE avatar IS NOT NULL;

-- Jobs: work done outside a request, claimed by the runner.

-- name: InsertJob :exec
INSERT INTO jobs (id, kind, payload, run_at, attempts, created_at)
VALUES (sqlc.arg(id), sqlc.arg(kind), sqlc.arg(payload), sqlc.arg(run_at), 0, sqlc.arg(now));

-- name: ListDueJobs :many
-- A page of due jobs after the one at (after_run_at, after_id), so a pass
-- can walk past jobs it leaves to others.
SELECT id, kind, run_at FROM jobs
WHERE done_at IS NULL AND attempts < sqlc.arg(max_attempts) AND run_at <= sqlc.arg(now)
  AND (locked_until IS NULL OR locked_until < sqlc.arg(now))
  AND (run_at > sqlc.arg(after_run_at) OR (run_at = sqlc.arg(after_run_at) AND id > sqlc.arg(after_id)))
ORDER BY run_at, id
LIMIT CAST(sqlc.arg(max_rows) AS BIGINT);

-- name: ListDueJobsOfKind :many
SELECT id FROM jobs
WHERE kind = sqlc.arg(kind) AND done_at IS NULL AND attempts < sqlc.arg(max_attempts) AND run_at <= sqlc.arg(now)
  AND (locked_until IS NULL OR locked_until < sqlc.arg(now))
ORDER BY run_at, id
LIMIT CAST(sqlc.arg(max_rows) AS BIGINT);

-- name: ClaimJob :one
UPDATE jobs SET locked_until = sqlc.arg(locked_until), attempts = attempts + 1
WHERE id = sqlc.arg(id) AND done_at IS NULL AND attempts < sqlc.arg(max_attempts)
  AND (locked_until IS NULL OR locked_until < sqlc.arg(now))
RETURNING *;

-- name: FinishJob :exec
UPDATE jobs SET done_at = sqlc.arg(now), locked_until = NULL, last_error = NULL WHERE id = sqlc.arg(id);

-- name: RetryJob :exec
UPDATE jobs SET run_at = sqlc.arg(run_at), last_error = sqlc.arg(last_error), locked_until = NULL WHERE id = sqlc.arg(id);

-- name: GetJob :one
SELECT * FROM jobs WHERE id = sqlc.arg(id);

-- name: DeleteOldJobs :execrows
DELETE FROM jobs
WHERE (done_at IS NOT NULL AND done_at < sqlc.arg(done_before))
   OR (done_at IS NULL AND attempts >= sqlc.arg(max_attempts) AND run_at < sqlc.arg(failed_before));

-- Notifications
--
-- What a user reads back counts only where they can still see it: they are
-- still a member, and see what it is about (the rule in syncer's viewer.sees,
-- which the notifier asks). Access lost later, or a note moved out of their
-- sight, hides the rest. Nor does one about something removed: a deleted
-- notebook, note, thread or file, or one in a deleted subnotebook. These are hidden
-- and not deleted, so restoring it brings them back.

-- name: InsertNotification :exec
INSERT INTO notifications (id, user_id, notebook_id, kind, note_thread_id, actor_id, title, body, in_app, created_at, file_id)
VALUES (sqlc.arg(id), sqlc.arg(user_id), sqlc.arg(notebook_id), sqlc.arg(kind), sqlc.narg(note_thread_id), sqlc.narg(actor_id),
        sqlc.arg(title), sqlc.arg(body), sqlc.arg(in_app), sqlc.arg(now), sqlc.narg(file_id));

-- name: GetNotification :one
SELECT * FROM notifications WHERE id = sqlc.arg(id);

-- name: ListNotifications :many
SELECT n.id, n.notebook_id, n.kind, n.note_thread_id, n.file_id, n.actor_id, COALESCE(u.name, '') AS actor_name,
       n.title, n.body, n.created_at, n.read_at, u.avatar AS actor_avatar
FROM notifications n LEFT JOIN users u ON u.id = n.actor_id
LEFT JOIN note_threads th ON th.id = n.note_thread_id
LEFT JOIN notes g ON g.id = th.note_id
LEFT JOIN subnotebooks p ON p.id = g.subnotebook_id
LEFT JOIN files f ON f.id = n.file_id
LEFT JOIN subnotebooks fp ON fp.id = f.subnotebook_id
WHERE n.user_id = sqlc.arg(user_id) AND n.in_app = TRUE
  AND (n.created_at < sqlc.arg(before_at) OR (n.created_at = sqlc.arg(before_at) AND n.id < sqlc.arg(before_id)))
  AND EXISTS (SELECT 1 FROM memberships m WHERE m.notebook_id = n.notebook_id AND m.user_id = n.user_id)
  AND EXISTS (SELECT 1 FROM notebooks w WHERE w.id = n.notebook_id AND w.deleted_at IS NULL)
  AND (n.note_thread_id IS NULL OR th.id IS NOT NULL AND th.deleted_at IS NULL AND g.deleted_at IS NULL AND p.deleted_at IS NULL)
  AND (n.file_id IS NULL OR f.id IS NOT NULL AND f.deleted_at IS NULL AND fp.deleted_at IS NULL)
ORDER BY n.created_at DESC, n.id DESC
LIMIT CAST(sqlc.arg(max_rows) AS BIGINT);

-- name: CountUnreadNotifications :many
-- How many a user has not read about each thing. Who may see the thing is not
-- for SQL to say (syncer.SeesThread, SeesFile), so the caller adds up those
-- that they do.
SELECT n.notebook_id, n.note_thread_id, n.file_id, COUNT(*) AS unread FROM notifications n
LEFT JOIN note_threads th ON th.id = n.note_thread_id
LEFT JOIN notes g ON g.id = th.note_id
LEFT JOIN subnotebooks p ON p.id = g.subnotebook_id
LEFT JOIN files f ON f.id = n.file_id
LEFT JOIN subnotebooks fp ON fp.id = f.subnotebook_id
WHERE n.user_id = sqlc.arg(user_id) AND n.in_app = TRUE AND n.read_at IS NULL
  AND EXISTS (SELECT 1 FROM memberships m WHERE m.notebook_id = n.notebook_id AND m.user_id = n.user_id)
  AND EXISTS (SELECT 1 FROM notebooks w WHERE w.id = n.notebook_id AND w.deleted_at IS NULL)
  AND (n.note_thread_id IS NULL OR th.id IS NOT NULL AND th.deleted_at IS NULL AND g.deleted_at IS NULL AND p.deleted_at IS NULL)
  AND (n.file_id IS NULL OR f.id IS NOT NULL AND f.deleted_at IS NULL AND fp.deleted_at IS NULL)
GROUP BY n.notebook_id, n.note_thread_id, n.file_id;

-- name: MarkCheckoutReminded :exec
-- The holder of a file's check-out was reminded of it, now: a check-out
-- made after this is reminded of in its turn.
INSERT INTO file_checkout_reminders (file_id, reminded_at) VALUES (sqlc.arg(file_id), sqlc.arg(now))
ON CONFLICT (file_id) DO UPDATE SET reminded_at = excluded.reminded_at;

-- name: ListUsersNotifiedAbout :many
-- Who holds a notification about a note's thread, or about one in a subnotebook.
SELECT DISTINCT n.user_id FROM notifications n JOIN note_threads th ON th.id = n.note_thread_id
JOIN notes g ON g.id = th.note_id
WHERE g.id = sqlc.arg(id) OR g.subnotebook_id = sqlc.arg(id);

-- name: MarkNotificationRead :execrows
UPDATE notifications SET read_at = sqlc.arg(now)
WHERE id = sqlc.arg(id) AND user_id = sqlc.arg(user_id) AND read_at IS NULL;

-- name: MarkAllNotificationsRead :exec
-- Marks those up to and including a cursor (the newest the user has seen),
-- so one that arrived meanwhile stays unread.
UPDATE notifications SET read_at = sqlc.arg(now)
WHERE user_id = sqlc.arg(user_id) AND read_at IS NULL
  AND (created_at < sqlc.arg(through_at) OR (created_at = sqlc.arg(through_at) AND id <= sqlc.arg(through_id)));

-- name: ClearNotification :exec
DELETE FROM notifications WHERE id = sqlc.arg(id) AND user_id = sqlc.arg(user_id);

-- name: ClearNotificationsThrough :exec
-- Clears those up to and including a cursor (the newest the user has seen),
-- so one that arrived meanwhile stays.
DELETE FROM notifications
WHERE user_id = sqlc.arg(user_id)
  AND (created_at < sqlc.arg(through_at) OR (created_at = sqlc.arg(through_at) AND id <= sqlc.arg(through_id)));

-- name: SetNotificationEmailed :exec
UPDATE notifications SET emailed_at = sqlc.arg(now) WHERE id = sqlc.arg(id);

-- Jobs in the slow lane (backups), whose kinds share a prefix.

-- name: ListDueJobsOfLane :many
SELECT id FROM jobs
WHERE kind LIKE sqlc.arg(pattern) AND done_at IS NULL AND attempts < sqlc.arg(max_attempts) AND run_at <= sqlc.arg(now)
  AND (locked_until IS NULL OR locked_until < sqlc.arg(now))
ORDER BY run_at, id
LIMIT CAST(sqlc.arg(max_rows) AS BIGINT);

-- name: PurgeNotebook :exec
-- Removes a notebook and, by the foreign keys, everything in it.
DELETE FROM notebooks WHERE id = sqlc.arg(id);

-- name: GetAnyNotebook :one
-- A notebook whether or not it is deleted or still being imported.
SELECT * FROM notebooks WHERE id = sqlc.arg(id);

-- Account deletion

-- name: ListUserMemberships :many
-- Every notebook a user belongs to, deleted ones too, with how many
-- members and owners each has.
SELECT w.id, w.name, w.is_personal, w.deleted_at, m.role,
       (SELECT COUNT(*) FROM memberships x WHERE x.notebook_id = w.id) AS members,
       (SELECT COUNT(*) FROM memberships x WHERE x.notebook_id = w.id AND x.role = 'owner') AS owners
FROM memberships m JOIN notebooks w ON w.id = m.notebook_id
WHERE m.user_id = sqlc.arg(user_id)
ORDER BY w.name, w.id;

-- name: CountInstanceAdmins :one
SELECT COUNT(*) FROM users WHERE is_instance_admin AND deleted_at IS NULL;

-- name: LockOwners :exec
-- Holds a notebook's owners' rows until the transaction ends, so two
-- owners leaving at once on Postgres cannot leave none: the second waits,
-- then counts again. SQLite transactions are serialized already.
UPDATE memberships SET role = role WHERE notebook_id = sqlc.arg(notebook_id) AND role = 'owner';

-- name: ListActorNotifications :many
-- The notifications someone's actions sent to others, whose text names
-- them.
SELECT id, kind, title, body FROM notifications WHERE actor_id = sqlc.arg(actor_id) AND user_id <> sqlc.arg(actor_id);

-- name: UpdateNotificationText :exec
UPDATE notifications SET title = sqlc.arg(title), body = sqlc.arg(body) WHERE id = sqlc.arg(id);

-- name: ListInstanceAdmins :many
SELECT * FROM users WHERE is_instance_admin AND deleted_at IS NULL ORDER BY id;

-- name: AnonymizeUser :exec
UPDATE users SET name = 'Deleted user', email = sqlc.arg(email), settings = '{}', is_instance_admin = FALSE,
    avatar = NULL, deleted_at = sqlc.arg(now), updated_at = sqlc.arg(now)
WHERE id = sqlc.arg(id);

-- name: DeleteUserSessions :exec
DELETE FROM sessions WHERE user_id = sqlc.arg(user_id);

-- name: DeleteUserPasskeys :exec
DELETE FROM passkeys WHERE user_id = sqlc.arg(user_id);

-- name: DeleteUserChallenges :exec
DELETE FROM webauthn_challenges WHERE user_id = sqlc.arg(user_id);

-- name: DeleteMagicLinks :exec
DELETE FROM magic_links WHERE email = sqlc.arg(email);

-- name: DeleteMemberNotifications :exec
-- What someone was told about a notebook they have left.
DELETE FROM notifications WHERE user_id = sqlc.arg(user_id) AND notebook_id = sqlc.arg(notebook_id);

-- name: DeleteGuestSubnotebookNotifications :exec
-- What a guest was told about a subnotebook no longer shared with them.
DELETE FROM notifications WHERE user_id = sqlc.arg(user_id)
    AND (note_thread_id IN (SELECT note_threads.id FROM note_threads WHERE note_threads.note_id IN (
            SELECT notes.id FROM notes WHERE notes.subnotebook_id = sqlc.arg(subnotebook_id)))
         OR file_id IN (SELECT files.id FROM files WHERE files.subnotebook_id = sqlc.arg(subnotebook_id)));

-- name: DeleteUserEmailChanges :exec
DELETE FROM email_changes WHERE user_id = sqlc.arg(user_id);

-- name: DeleteUserUnfiled :exec
-- What is in someone's Unfiled, in every notebook, as their account goes.
DELETE FROM notes WHERE unfiled_by = sqlc.arg(user_id);

-- name: DeleteUserWords :exec
DELETE FROM dictionary_words WHERE user_id = sqlc.arg(user_id);

-- name: DeleteUserRuns :exec
-- What their agents and rules did, which holds words of theirs.
DELETE FROM agent_runs WHERE user_id = sqlc.arg(user_id);

-- name: DeleteUserRules :exec
DELETE FROM rules WHERE user_id = sqlc.arg(user_id);

-- name: DeleteUserSearches :exec
DELETE FROM saved_searches WHERE user_id = sqlc.arg(user_id);

-- name: DeleteUserFavorites :exec
DELETE FROM favorites WHERE user_id = sqlc.arg(user_id);

-- name: DeletePrivateChanges :exec
-- What the log says of rows one person alone could see (store.PrivateScope).
DELETE FROM change_log WHERE scope = sqlc.arg(scope);

-- name: DeleteUserMemberships :exec
DELETE FROM memberships WHERE user_id = sqlc.arg(user_id);

-- name: DeleteUserSubnotebookAccess :exec
DELETE FROM subnotebook_people WHERE user_id = sqlc.arg(user_id);

-- name: DeleteUserNotifications :exec
DELETE FROM notifications WHERE user_id = sqlc.arg(user_id);

-- name: DeleteUserSecurityEvents :exec
DELETE FROM security_events WHERE user_id = sqlc.arg(user_id);

-- name: DeleteUserKnownDevices :exec
DELETE FROM known_devices WHERE user_id = sqlc.arg(user_id);

-- name: ListUserThemes :many
SELECT * FROM user_themes WHERE user_id = sqlc.arg(user_id) ORDER BY created_at, id;

-- name: GetUserTheme :one
SELECT * FROM user_themes WHERE id = sqlc.arg(id) AND user_id = sqlc.arg(user_id);

-- name: CountUserThemes :one
SELECT COUNT(*) FROM user_themes WHERE user_id = sqlc.arg(user_id);

-- name: UpsertUserTheme :execrows
-- Writes a theme, keeping when it was made. Someone else's id changes
-- nothing: no rows, which the caller answers as not found.
INSERT INTO user_themes (id, user_id, name, body, created_at, updated_at)
VALUES (sqlc.arg(id), sqlc.arg(user_id), sqlc.arg(name), sqlc.arg(body), sqlc.arg(now), sqlc.arg(now))
ON CONFLICT (id) DO UPDATE SET name = excluded.name, body = excluded.body, updated_at = excluded.updated_at
WHERE user_themes.user_id = excluded.user_id;

-- name: DeleteUserTheme :execrows
DELETE FROM user_themes WHERE id = sqlc.arg(id) AND user_id = sqlc.arg(user_id);

-- name: DeleteUserThemes :exec
DELETE FROM user_themes WHERE user_id = sqlc.arg(user_id);

-- name: ListFormerMembers :many
-- People whose work is in a notebook (notes, comments and files) but who are no
-- longer members: those who left, and deleted accounts. What is in someone
-- else's Unfiled says nothing here.
SELECT u.id, u.name, u.deleted_at, u.bot_of, u.avatar FROM users u
WHERE u.id IN (
    SELECT g.created_by FROM notes g WHERE g.notebook_id = sqlc.arg(notebook_id) AND (g.unfiled_by IS NULL OR g.unfiled_by = sqlc.arg(viewer_id))
    UNION SELECT g.changed_by FROM notes g WHERE g.notebook_id = sqlc.arg(notebook_id) AND (g.unfiled_by IS NULL OR g.unfiled_by = sqlc.arg(viewer_id))
    UNION SELECT pc.author_id FROM note_comments pc JOIN notes g ON g.id = pc.note_id
        WHERE pc.notebook_id = sqlc.arg(notebook_id) AND (g.unfiled_by IS NULL OR g.unfiled_by = sqlc.arg(viewer_id))
    UNION SELECT pt.created_by FROM note_threads pt JOIN notes g ON g.id = pt.note_id
        WHERE pt.notebook_id = sqlc.arg(notebook_id) AND (g.unfiled_by IS NULL OR g.unfiled_by = sqlc.arg(viewer_id))
    UNION SELECT a.uploaded_by FROM note_attachments a JOIN notes g ON g.id = a.note_id
        WHERE a.notebook_id = sqlc.arg(notebook_id) AND (g.unfiled_by IS NULL OR g.unfiled_by = sqlc.arg(viewer_id))
    UNION SELECT fv.uploaded_by FROM file_versions fv WHERE fv.notebook_id = sqlc.arg(notebook_id)
)
AND u.id NOT IN (SELECT m.user_id FROM memberships m WHERE m.notebook_id = sqlc.arg(notebook_id))
ORDER BY u.name, u.id;

-- Security log and known devices

-- name: InsertSecurityEvent :exec
INSERT INTO security_events (id, user_id, kind, method, new_device, detail, ip, user_agent, created_at)
VALUES (sqlc.arg(id), sqlc.arg(user_id), sqlc.arg(kind), sqlc.arg(method), sqlc.arg(new_device), sqlc.arg(detail),
        sqlc.arg(ip), sqlc.arg(user_agent), sqlc.arg(now));

-- name: ListSecurityEvents :many
-- A user's security log, newest first, a page at a time: IDs grow with
-- time, so the page after one starts below its last ID.
SELECT * FROM security_events
WHERE user_id = sqlc.arg(user_id) AND (CAST(sqlc.arg(before) AS TEXT) = '' OR id < CAST(sqlc.arg(before) AS TEXT))
ORDER BY id DESC
LIMIT CAST(sqlc.arg(max_rows) AS BIGINT);

-- name: ListEmailChangesSince :many
-- Every account's changes of address since a time, the latest first.
SELECT user_id, detail FROM security_events
WHERE kind = 'email_changed' AND created_at >= sqlc.arg(since) ORDER BY id DESC;

-- name: CountKnownDevices :one
SELECT COUNT(*) FROM known_devices WHERE user_id = sqlc.arg(user_id);

-- name: TouchKnownDevice :execrows
UPDATE known_devices SET last_seen_at = sqlc.arg(now)
WHERE user_id = sqlc.arg(user_id) AND device_hash = sqlc.arg(device_hash);

-- name: InsertKnownDevice :exec
INSERT INTO known_devices (user_id, device_hash, created_at, last_seen_at)
VALUES (sqlc.arg(user_id), sqlc.arg(device_hash), sqlc.arg(now), sqlc.arg(now))
ON CONFLICT (user_id, device_hash) DO UPDATE SET last_seen_at = excluded.last_seen_at;

-- Upkeep: sign-in tokens and records past their use, removed hourly.

-- name: DeleteEndedSessions :execrows
DELETE FROM sessions WHERE expires_at < sqlc.arg(before) OR revoked_at < sqlc.arg(before);

-- name: DeleteOldMagicLinks :execrows
DELETE FROM magic_links WHERE expires_at < sqlc.arg(before);

-- name: DeleteOldEmailChanges :execrows
DELETE FROM email_changes WHERE expires_at < sqlc.arg(before);

-- name: DeleteExpiredChallenges :execrows
DELETE FROM webauthn_challenges WHERE expires_at < sqlc.arg(before);

-- name: DeleteClosedInvites :execrows
DELETE FROM invites
WHERE expires_at < sqlc.arg(before) OR accepted_at < sqlc.arg(before) OR revoked_at < sqlc.arg(before);

-- name: DeleteOldSecurityEvents :execrows
DELETE FROM security_events WHERE created_at < sqlc.arg(before);

-- name: DeleteOldKnownDevices :execrows
DELETE FROM known_devices WHERE last_seen_at < sqlc.arg(before);

-- API tokens

-- name: InsertApiToken :exec
INSERT INTO api_tokens (id, user_id, name, token_hash, can_write, all_notebooks, created_at, expires_at)
VALUES (sqlc.arg(id), sqlc.arg(user_id), sqlc.arg(name), sqlc.arg(token_hash), sqlc.arg(can_write),
        sqlc.arg(all_notebooks), sqlc.arg(now), sqlc.narg(expires_at));

-- name: GetApiToken :one
-- One of someone's tokens that is not revoked.
SELECT * FROM api_tokens WHERE id = sqlc.arg(id) AND user_id = sqlc.arg(user_id) AND revoked_at IS NULL;

-- name: SetApiTokenAllNotebooks :exec
UPDATE api_tokens SET all_notebooks = sqlc.arg(all_notebooks) WHERE id = sqlc.arg(id);

-- name: InsertApiTokenNotebook :exec
INSERT INTO api_token_notebooks (token_id, notebook_id) VALUES (sqlc.arg(token_id), sqlc.arg(notebook_id));

-- name: DeleteApiTokenNotebooks :exec
DELETE FROM api_token_notebooks WHERE token_id = sqlc.arg(token_id);

-- name: ListApiTokenNotebooks :many
-- The notebooks a token reaches, when it does not reach them all.
SELECT notebook_id FROM api_token_notebooks WHERE token_id = sqlc.arg(token_id) ORDER BY notebook_id;

-- name: ListUserApiTokenNotebooks :many
-- The notebooks each of someone's tokens reaches, for the list of them.
SELECT w.token_id, w.notebook_id FROM api_token_notebooks w
JOIN api_tokens t ON t.id = w.token_id
WHERE t.user_id = sqlc.arg(user_id) AND t.revoked_at IS NULL
ORDER BY w.token_id, w.notebook_id;

-- name: ListApiTokens :many
-- Someone's tokens not revoked, newest first; those expired stay until revoked.
SELECT * FROM api_tokens WHERE user_id = sqlc.arg(user_id) AND revoked_at IS NULL
ORDER BY created_at DESC, id DESC;

-- name: CountApiTokens :one
SELECT COUNT(*) FROM api_tokens WHERE user_id = sqlc.arg(user_id) AND revoked_at IS NULL;

-- name: GetApiTokenByHash :one
SELECT * FROM api_tokens WHERE token_hash = sqlc.arg(token_hash) AND revoked_at IS NULL;

-- name: RevokeApiToken :one
UPDATE api_tokens SET revoked_at = sqlc.arg(now)
WHERE id = sqlc.arg(id) AND user_id = sqlc.arg(user_id) AND revoked_at IS NULL
RETURNING name;

-- name: RevokeUserApiTokens :exec
-- Ends every token someone made when an admin signs them out everywhere: a
-- token outlives sessions, so a stolen one would.
-- Their bots' go too.
UPDATE api_tokens SET revoked_at = sqlc.arg(now) WHERE revoked_at IS NULL
    AND (user_id = sqlc.arg(user_id) OR user_id IN (SELECT b.id FROM users b WHERE b.bot_of = CAST(sqlc.arg(user_id) AS TEXT)));

-- name: ListBotTokens :many
-- The tokens of someone's bots that are not revoked, newest first.
SELECT * FROM api_tokens WHERE revoked_at IS NULL
    AND user_id IN (SELECT b.id FROM users b WHERE b.bot_of = CAST(sqlc.arg(owner_id) AS TEXT))
ORDER BY created_at DESC, id DESC;

-- name: DeleteMemberApiTokenNotebooks :exec
-- Takes a notebook someone leaves out of what their tokens reach, so a
-- token does not come back to life there if they join it again.
DELETE FROM api_token_notebooks
WHERE notebook_id = sqlc.arg(notebook_id)
    AND token_id IN (SELECT id FROM api_tokens WHERE user_id = sqlc.arg(user_id));

-- name: InsertAgentPlace :exec
INSERT INTO agent_places (token_id, bot_id, notebook_id, kind, subnotebook_id)
VALUES (sqlc.narg(token_id), sqlc.narg(bot_id), sqlc.arg(notebook_id), sqlc.arg(kind), sqlc.arg(subnotebook_id));

-- name: DeleteAgentPlaces :exec
-- Those of one token or one bot.
DELETE FROM agent_places WHERE token_id = sqlc.narg(token_id) OR bot_id = sqlc.narg(bot_id);

-- name: ListAgentPlaces :many
-- What one token or one bot reaches in places.
SELECT notebook_id, kind, subnotebook_id FROM agent_places WHERE token_id = sqlc.narg(token_id) OR bot_id = sqlc.narg(bot_id)
ORDER BY notebook_id, kind, subnotebook_id;

-- name: ListUserAgentPlaces :many
-- What each of someone's tokens and bots reaches in places.
SELECT token_id, bot_id, notebook_id, kind, subnotebook_id FROM agent_places
WHERE token_id IN (SELECT t.id FROM api_tokens t WHERE t.user_id = sqlc.arg(user_id) AND t.revoked_at IS NULL)
    OR bot_id IN (SELECT b.id FROM users b WHERE b.bot_of = CAST(sqlc.arg(user_id) AS TEXT))
ORDER BY notebook_id, kind, subnotebook_id;

-- name: DeleteMemberAgentPlaces :exec
-- As DeleteMemberApiTokenNotebooks, for the places in it that their tokens and bots reach.
DELETE FROM agent_places
WHERE notebook_id = sqlc.arg(notebook_id)
    AND (token_id IN (SELECT t.id FROM api_tokens t WHERE t.user_id = sqlc.arg(user_id))
        OR bot_id IN (SELECT b.id FROM users b WHERE b.bot_of = CAST(sqlc.arg(user_id) AS TEXT)));

-- name: RevokeEmptyApiTokens :exec
-- Ends someone's tokens that reach chosen notebooks and now none of them.
UPDATE api_tokens SET revoked_at = sqlc.arg(now)
WHERE user_id = sqlc.arg(user_id) AND NOT all_notebooks AND revoked_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM api_token_notebooks w WHERE w.token_id = api_tokens.id)
    AND NOT EXISTS (SELECT 1 FROM agent_places p WHERE p.token_id = api_tokens.id);

-- name: TouchApiToken :exec
-- Records a use, at most once per interval, so a busy script does not write
-- every time.
UPDATE api_tokens SET last_used_at = sqlc.arg(now)
WHERE id = sqlc.arg(id) AND (last_used_at IS NULL OR last_used_at < sqlc.arg(before));

-- name: DeleteUserApiTokens :exec
DELETE FROM api_tokens WHERE user_id = sqlc.arg(user_id)
    OR user_id IN (SELECT b.id FROM users b WHERE b.bot_of = CAST(sqlc.arg(user_id) AS TEXT));

-- Bots

-- name: CreateBot :exec
INSERT INTO users (id, email, name, is_instance_admin, settings, created_at, updated_at, bot_of)
VALUES (sqlc.arg(id), sqlc.arg(email), sqlc.arg(name), FALSE, '{}', sqlc.arg(now), sqlc.arg(now), sqlc.narg(owner_id));

-- name: ListBots :many
SELECT * FROM users WHERE bot_of = sqlc.narg(owner_id) AND deleted_at IS NULL ORDER BY name, id;

-- name: GetBot :one
SELECT * FROM users WHERE id = sqlc.arg(id) AND bot_of = sqlc.narg(owner_id) AND deleted_at IS NULL;

-- name: SetBotOff :exec
UPDATE users SET bot_off_at = sqlc.narg(off_at), updated_at = sqlc.arg(now) WHERE id = sqlc.arg(id);

-- name: DeleteBot :exec
-- Its name stays, on what it did.
UPDATE users SET deleted_at = sqlc.arg(now), avatar = NULL, updated_at = sqlc.arg(now) WHERE id = sqlc.arg(id);

-- name: AnonymizeBots :exec
-- With the account of the person whose they are.
UPDATE users SET name = 'Deleted user', avatar = NULL, deleted_at = sqlc.arg(now), updated_at = sqlc.arg(now)
WHERE bot_of = sqlc.narg(owner_id);

-- Signing in to the desktop app

-- name: InsertDesktopCode :exec
INSERT INTO desktop_codes (code_hash, user_id, challenge, created_at, expires_at, ends_at)
VALUES (sqlc.arg(code_hash), sqlc.arg(user_id), sqlc.arg(challenge), sqlc.arg(now), sqlc.arg(expires_at), sqlc.arg(ends_at));

-- name: TakeDesktopCode :one
-- A code is spent by trying it, right or wrong, so it can't be guessed at.
DELETE FROM desktop_codes WHERE code_hash = sqlc.arg(code_hash) AND expires_at > sqlc.arg(now)
RETURNING user_id, challenge, ends_at;

-- name: PurgeDesktopCodes :exec
DELETE FROM desktop_codes WHERE expires_at <= sqlc.arg(now);

-- name: DeleteUserDesktopCodes :exec
DELETE FROM desktop_codes WHERE user_id = sqlc.arg(user_id);

-- Signing in with an organization (OpenID Connect)

-- name: InsertOIDCSignIn :exec
INSERT INTO oidc_signins (state_hash, browser_hash, nonce, verifier, next, trial, trial_hash, user_id, created_at, expires_at)
VALUES (sqlc.arg(state_hash), sqlc.arg(browser_hash), sqlc.arg(nonce), sqlc.arg(verifier), sqlc.arg(next),
        sqlc.arg(trial), sqlc.arg(trial_hash), sqlc.narg(user_id), sqlc.arg(now), sqlc.arg(expires_at));

-- name: UseOIDCSignIn :one
-- A sign-in comes back once: the state is spent by trying it.
UPDATE oidc_signins SET used_at = sqlc.arg(now)
WHERE state_hash = sqlc.arg(state_hash) AND used_at IS NULL AND expires_at > sqlc.arg(now)
RETURNING browser_hash, nonce, verifier, next, trial, trial_hash, user_id;

-- name: MarkOIDCTried :exec
UPDATE oidc_signins SET tried_at = sqlc.arg(now), tried_email = sqlc.arg(email) WHERE state_hash = sqlc.arg(state_hash);

-- name: ListOIDCTries :many
-- The addresses an admin's tries of one connection signed in since then.
SELECT tried_email FROM oidc_signins
WHERE user_id = sqlc.arg(user_id) AND trial_hash = sqlc.arg(trial_hash) AND tried_at > sqlc.arg(since);

-- name: PurgeOIDCSignIns :exec
DELETE FROM oidc_signins WHERE created_at < sqlc.arg(before);

-- name: DeleteUserOIDCSignIns :exec
DELETE FROM oidc_signins WHERE user_id = sqlc.arg(user_id);

-- name: LinkOIDCSubject :execrows
-- Links an account to a subject at the provider, unless the account is
-- linked under this connection already or the subject is linked to
-- another account: then it changes nothing and counts 0.
INSERT INTO oidc_links (user_id, issuer, client_id, subject, created_at)
VALUES (sqlc.arg(user_id), sqlc.arg(issuer), sqlc.arg(client_id), sqlc.arg(subject), sqlc.arg(now))
ON CONFLICT DO NOTHING;

-- name: GetOIDCLink :one
SELECT subject FROM oidc_links
WHERE user_id = sqlc.arg(user_id) AND issuer = sqlc.arg(issuer) AND client_id = sqlc.arg(client_id);

-- name: GetOIDCLinkOwner :one
-- The account a subject is linked to.
SELECT user_id FROM oidc_links
WHERE issuer = sqlc.arg(issuer) AND client_id = sqlc.arg(client_id) AND subject = sqlc.arg(subject);

-- name: ListOIDCLinked :many
-- The accounts linked under a connection.
SELECT user_id FROM oidc_links WHERE issuer = sqlc.arg(issuer) AND client_id = sqlc.arg(client_id);

-- name: DeleteUserOIDCLinks :execrows
DELETE FROM oidc_links WHERE user_id = sqlc.arg(user_id);

-- Email a note in

-- name: GetInboundAddress :one
SELECT * FROM inbound_addresses WHERE user_id = sqlc.arg(user_id);

-- name: GetInboundAddressByHash :one
SELECT * FROM inbound_addresses WHERE token_hash = sqlc.arg(token_hash);

-- name: PutInboundAddress :exec
-- A new address in place of the one before, if there was one. Whom it takes mail from stays.
INSERT INTO inbound_addresses (user_id, token, token_hash, senders, created_at)
VALUES (sqlc.arg(user_id), sqlc.arg(token), sqlc.arg(token_hash), '[]', sqlc.arg(now))
ON CONFLICT (user_id) DO UPDATE SET token = excluded.token, token_hash = excluded.token_hash, created_at = excluded.created_at;

-- name: SetInboundSenders :execrows
UPDATE inbound_addresses SET senders = sqlc.arg(senders) WHERE user_id = sqlc.arg(user_id);

-- name: DeleteInboundAddress :exec
DELETE FROM inbound_addresses WHERE user_id = sqlc.arg(user_id);

-- name: InsertInboundMail :exec
INSERT INTO inbound_mail (id, user_id, note_id, from_address, subject, outcome, size, partial, received_at)
VALUES (sqlc.arg(id), sqlc.arg(user_id), sqlc.narg(note_id), sqlc.arg(from_address), sqlc.arg(subject), sqlc.arg(outcome), sqlc.arg(size), sqlc.arg(partial), sqlc.arg(now));

-- name: ListInboundMail :many
SELECT * FROM inbound_mail WHERE user_id = sqlc.arg(user_id) ORDER BY received_at DESC, id DESC LIMIT 30;

-- name: InboundMailOfNote :one
SELECT * FROM inbound_mail WHERE user_id = sqlc.arg(user_id) AND note_id = sqlc.arg(note_id) ORDER BY received_at LIMIT 1;

-- name: InboundMailSince :one
-- What an address took and what it turned away since a time.
SELECT COUNT(note_id) AS made, CAST(COUNT(*) - COUNT(note_id) AS BIGINT) AS refused,
	CAST(COALESCE(SUM(CASE WHEN note_id IS NULL THEN 0 ELSE size END), 0) AS BIGINT) AS bytes
FROM inbound_mail WHERE user_id = sqlc.arg(user_id) AND received_at > sqlc.arg(since);

-- name: PurgeInboundMail :exec
DELETE FROM inbound_mail WHERE received_at < sqlc.arg(before);

-- name: DeleteInboundMailOf :exec
DELETE FROM inbound_mail WHERE user_id = sqlc.arg(user_id);

-- name: ListAskingConsents :many
-- What someone has turned on for themselves, and what is on for the notebooks they are in.
SELECT c.id, c.address FROM asking_consents c
WHERE c.user_id = sqlc.arg(user_id)
   OR c.notebook_id IN (SELECT m.notebook_id FROM memberships m WHERE m.user_id = sqlc.arg(user_id));

-- name: GiveAskingConsent :exec
INSERT INTO asking_consents (id, notebook_id, user_id, address, given_by, created_at)
VALUES (sqlc.arg(id), sqlc.arg(notebook_id), sqlc.arg(user_id), sqlc.arg(address), sqlc.arg(given_by), sqlc.arg(now))
ON CONFLICT (id) DO UPDATE SET address = excluded.address, given_by = excluded.given_by, created_at = excluded.created_at;

-- name: TakeAskingConsent :exec
DELETE FROM asking_consents WHERE id = sqlc.arg(id);
