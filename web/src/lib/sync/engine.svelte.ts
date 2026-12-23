// The sync engine: keeps every library's replica in IndexedDB, sends
// local edits from the outbox, pulls changes when the server pokes, and
// carries on offline.
import { uuid } from '../uuid';
import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { api, ApiError, call } from '../api/client';
import { local, type Pending } from './db';
import * as journal from './journal';
import { saveTyping } from './openBooks.svelte';
import { SYNC_SCHEMA, type Entity, type Values } from './entities';
import { Clock } from './hlc';
import { onePush, PUSH_BATCH, upgrade } from './outbox';
import { forgetFiles } from '../fileCache';
import { markSynced } from '../perf';
import { toasts } from '../toasts.svelte';
import { Replica, type Op, type OpResult, type Row } from './replica.svelte';
import { writtenSince, type Step } from './steps';
import { resetDoc } from './docResets.svelte';
import { keep, NO_REASON, typingIn, type Refused } from '../recovered/keep';
import type { BookRole } from '../drafts/types';

const DEVICE_KEY = 'preston.device';
/** How many undo steps are kept: a step is one edit, or a group of them. */
const UNDO_STEPS = 100;

function deviceId(): string {
	try {
		let id = localStorage.getItem(DEVICE_KEY);
		if (!id) {
			id = uuid().replaceAll('-', '').slice(0, 12);
			localStorage.setItem(DEVICE_KEY, id);
		}
		return id;
	} catch {
		return uuid().replaceAll('-', '').slice(0, 12);
	}
}

// paused: the server wants a newer app, and nothing is sent until a reload.
// waiting: the server answers but has not taken the last edits, and they are
// sent again in a while.
export type SyncState = 'synced' | 'syncing' | 'offline' | 'paused' | 'waiting';

/** The server read the edits and will not take them, whatever is sent with them. */
const unreadable = (err: unknown) =>
	err instanceof ApiError &&
	(err.status === 413 || ((err.status === 400 || err.status === 422) && !/^http_/.test(err.code)));

/** Something that stands in the way of one library's edits, and perhaps not another's. */
const oneLibrary = (err: unknown) =>
	err instanceof ApiError &&
	(unreadable(err) || ![0, 401, 409, 426, 429, 503].includes(err.status));

class SyncEngine {
	replicas = new SvelteMap<string, Replica>();
	pending = $state(0);
	/** True once the server has asked for a newer app; nothing syncs until a reload. */
	updateRequired = $state(false);
	#busy = $state(0);
	#online = $state(true);
	/** The server has not taken the last edits sent, though it answers. */
	#waiting = $state(false);
	state: SyncState = $derived(
		this.updateRequired
			? 'paused'
			: !this.#online
				? 'offline'
				: this.#waiting
					? 'waiting'
					: this.#busy > 0
						? 'syncing'
						: 'synced'
	);

	/**
	 * Called when a request is refused as not signed in. It resolves to
	 * whether the session has ended; false when the refusal was not the
	 * server's own (a proxy's), and the engine tries again later.
	 */
	onSignedOut: () => Promise<boolean> = async () => true;

	/**
	 * Called when the server refuses to sync with this version of the app.
	 * Sync stops, keeping every unsent edit, until the page reloads.
	 */
	onUpdateRequired: () => void = () => {};
	/** The person the edits are made as, sent with each push. */
	user: string | null = null;
	/** The browser signed in as someone else since: the page must start again. */
	onOtherUser: () => void = () => {};

	#clock = new Clock(deviceId());
	#socket: WebSocket | null = null;
	#retry = 0;
	/** How many times in a row that has been. */
	#refusals = 0;
	/** The message that says so. */
	#told: number | undefined;
	#retryTimer: ReturnType<typeof setTimeout> | undefined;
	#flushTimer: ReturnType<typeof setTimeout> | undefined;
	#running = false;
	/** Whether it syncs: started, and not stopped since (signing out stops it). */
	get running() {
		return this.#running;
	}
	#seq = new Map<string, number>();
	// The libraries with a copy from the server (see hasCopy), apart from
	// #seq so that what waits for a copy hears when one arrives, and not
	// at every pull.
	#copies = new SvelteSet<string>();
	// The sync epoch each library's copy came with (see pull).
	#epoch = new Map<string, string>();
	// The role this person was given in each book they were given one in. It
	// comes with a library's copy, which is made again when any of it changes.
	#books = new SvelteMap<string, Record<string, BookRole>>();
	/** What they were given in a book themselves; drafts/role.ts says what they are there. */
	givenIn(ws: string, projectId: string): BookRole | undefined {
		return this.#books.get(ws)?.[projectId];
	}
	#onlineListener = () => this.#reconnect(0);

	/** Loads and syncs the given libraries, and stays connected. */
	async start(libraryIds: string[]) {
		this.#running = true;
		window.addEventListener('online', this.#onlineListener);
		await this.#recover().catch((err) => console.warn('Preston: kept edits not recovered:', err));
		await this.setLibraries(libraryIds);
		this.pending = await local.outbox.count();
		this.#connect();
		void this.flush();
	}

	/** Disconnects and forgets everything in memory. */
	stop() {
		this.#running = false;
		window.removeEventListener('online', this.#onlineListener);
		clearTimeout(this.#retryTimer);
		clearTimeout(this.#flushTimer);
		this.#socket?.close();
		this.#socket = null;
		this.replicas.clear();
		this.#samples.clear();
		this.#seq.clear();
		this.#copies.clear();
		this.#epoch.clear();
		this.#books.clear();
		this.pending = 0;
	}

	/**
	 * Makes the replicas match the user's libraries: loads new ones, drops
	 * (and deletes locally) ones they no longer belong to, including any this
	 * device still holds from before they were removed while it was closed.
	 */
	async setLibraries(ids: string[]) {
		// What was typed a moment ago in one they are no longer in is kept with the rest.
		if ([...this.replicas.keys()].some((ws) => !ids.includes(ws))) saveTyping(true);
		// Edits on their way into IndexedDB are in it first.
		await this.#edits;
		const held = await local.meta.toCollection().primaryKeys();
		for (const ws of new Set([...this.replicas.keys(), ...held])) {
			if (!ids.includes(ws) && !this.#samples.has(ws)) {
				const unsent = await local.outbox.where('ws').equals(ws).sortBy('n');
				if (unsent.length) {
					let replica = this.replicas.get(ws);
					if (!replica) {
						replica = new Replica(ws, this.#clock);
						replica.replaceAll(await local.rows.where('ws').equals(ws).toArray());
					}
					await this.keepUnsent(ws, unsent, replica);
				}
				if (await local.drafts.where('ws').equals(ws).count())
					await (await import('../drafts/recover')).keepWaiting(ws);
				this.replicas.delete(ws);
				this.#seq.delete(ws);
				this.#copies.delete(ws);
				this.#epoch.delete(ws);
				this.#books.delete(ws);
				const { meta, rows, outbox, written, pictures, imports } = local;
				const { drafts, draftLists, draftTexts, draftWords } = local;
				const tables = [rows, outbox, written, pictures, imports];
				const ofDrafts = [drafts, draftLists, draftTexts, draftWords];
				await local.transaction('rw', [meta, ...tables, ...ofDrafts], async () => {
					await meta.delete(ws);
					for (const table of [...tables, ...ofDrafts]) await table.where('ws').equals(ws).delete();
				});
				void forgetFiles(ws);
			}
		}
		await Promise.all(ids.filter((ws) => !this.replicas.has(ws)).map((ws) => this.#load(ws)));
	}

	replica(ws: string | undefined): Replica | undefined {
		return ws ? this.replicas.get(ws) : undefined;
	}

	/**
	 * Whether this device holds a copy of the library from the server:
	 * one kept from an earlier visit, or a first sync done. A replica is
	 * empty until then.
	 */
	hasCopy(ws: string): boolean {
		return this.#copies.has(ws) || this.#samples.has(ws);
	}

	// Sample libraries, for the style guide: held in memory only, so the
	// components that show them work as usual while nothing done to them is
	// saved on the device or sent.
	#samples = new Set<string>();

	/** Makes a sample library from rows; see #samples. */
	sample(ws: string, rows: Row[]): Replica {
		const replica = new Replica(ws, this.#clock);
		replica.replaceAll(rows);
		this.#samples.add(ws);
		this.replicas.set(ws, replica);
		return replica;
	}

	dropSample(ws: string) {
		if (this.#samples.delete(ws)) this.replicas.delete(ws);
	}

	async #load(ws: string) {
		const replica = new Replica(ws, this.#clock);
		const meta = await local.meta.get(ws);
		const rows = await local.rows.where('ws').equals(ws).toArray();
		replica.epoch = meta?.epoch ?? '';
		replica.replaceAll(rows);
		this.replicas.set(ws, replica);
		if (meta) {
			this.#seq.set(ws, meta.seq);
			this.#copies.add(ws);
			// A copy from before it said the roles starts again, as one without an epoch does.
			if (meta.books) this.#books.set(ws, meta.books);
			if (meta.epoch && meta.books) this.#epoch.set(ws, meta.epoch);
			void this.pull(ws);
		} else {
			await this.#bootstrap(ws).catch((err) => this.#failed(err));
		}
	}

	#edits: Promise<unknown> = Promise.resolve();

	// Undo: each edit records the values it replaced. Edits made inside group()
	// undo together.
	#undo: Step[] = [];
	#undone = new Map<number, (at: string) => Promise<unknown>>();
	/**
	 * The groups edits are being made in now, the newest last. One may go on after
	 * another that began later, so each takes out only itself when it is done.
	 */
	#groups: number[] = [];
	#nextGroup = 1;
	get #group() {
		return this.#groups.at(-1) ?? 0;
	}
	#endGroup(group: number) {
		this.#groups.splice(this.#groups.lastIndexOf(group), 1);
	}
	canUndo = $state(false);

	/** Runs several edits that one undo should reverse together. */
	group<T>(fn: () => Promise<T>): Promise<T> {
		return this.#inGroup(this.#group || this.#nextGroup++, fn);
	}

	async #inGroup<T>(group: number, fn: () => Promise<T>): Promise<T> {
		this.#groups.push(group);
		try {
			return await fn();
		} finally {
			this.#endGroup(group);
		}
	}

	/**
	 * Runs edits as one group, like group(), and returns at once with the
	 * work and what reverses exactly those edits: the undo on a toast,
	 * which must not take back whatever was edited after it. `undone` is for
	 * what goes with the edits and is no edit itself, such as an import's
	 * pictures: it runs whichever way they are undone, with the time the rows
	 * they made went to the trash.
	 */
	track(
		fn: () => Promise<unknown>,
		undone?: (at: string) => Promise<unknown>
	): { done: Promise<unknown>; undo: () => Promise<boolean> } {
		const group = this.#group || this.#nextGroup++;
		if (undone) this.#undone.set(group, undone);
		const done = this.#inGroup(group, fn);
		const undo = async () => {
			// An undo pressed before the edit has landed waits for it.
			await done.catch(() => {});
			return this.#undoGroup(group);
		};
		return { done, undo };
	}

	/**
	 * Keeps the last UNDO_STEPS steps, each whole: a change to many rows is
	 * one step however many it touched, and is never cut in half.
	 */
	#trimUndo() {
		const groups = new Set(this.#undo.map((s) => s.group));
		if (groups.size <= UNDO_STEPS) return;
		const drop = new Set([...groups].slice(0, groups.size - UNDO_STEPS));
		this.#undo = this.#undo.filter((s) => !drop.has(s.group));
		for (const group of drop) this.#undone.delete(group);
	}

	/**
	 * Reverses the last edit, or group of edits: the undo of the keyboard, which
	 * does not say what it is about to take back. So it takes back nothing that
	 * would send words to the trash with it, nor goes on to an edit before that.
	 */
	async undo(): Promise<boolean> {
		const last = this.#undo.at(-1);
		if (!last) return false;
		const steps = this.#undo.filter((s) => s.group === last.group);
		if (writtenSince(steps, (ws) => this.replicas.get(ws))) return false;
		return this.#undoGroup(last.group);
	}

	async #undoGroup(group: number): Promise<boolean> {
		const steps = this.#undo.filter((s) => s.group === group).reverse();
		if (!steps.length) return false;
		this.#undo = this.#undo.filter((s) => s.group !== group);
		this.canUndo = this.#undo.length > 0;
		// Deleted at one time, so the trash brings back a chapter with its scenes.
		const deleted = { deleted_at: new Date().toISOString() };
		for (const ws of new Set(steps.map((s) => s.ws)))
			await this.together(
				ws,
				() => {
					for (const s of steps)
						if (s.ws === ws) void this.mutate(ws, s.entity, s.id, s.before ?? deleted);
				},
				{ undoable: false }
			);
		const undone = this.#undone.get(group);
		this.#undone.delete(group);
		await undone?.(deleted.deleted_at);
		return true;
	}

	/** Edits being gathered by together(), until its change returns. */
	#gathering: { ws: string; undoable: boolean; staged: { op: Op; row: Row }[] } | null = null;

	/**
	 * Runs edits that belong together and saves them in one write, so this
	 * device keeps all of them or none: a split takes words out of one
	 * section's document and puts them in another's. The change is not async:
	 * only what it does before it returns is in the write. Each edit shows as
	 * it is made, and one undo reverses them all, unless undoable is false.
	 * Settles as mutate() does; so does each edit's own promise, but at once.
	 */
	together(ws: string, change: () => void, opts: { undoable?: boolean } = {}): Promise<void> {
		// Inside another: part of the same write.
		if (this.#gathering) {
			if (this.#gathering.ws !== ws)
				return Promise.reject(new Error('Edits saved together must be in one library.'));
			change();
			return Promise.resolve();
		}
		if (!this.replicas.get(ws)) return Promise.reject(new Error('That library is not loaded.'));
		const gathering = { ws, undoable: opts.undoable !== false, staged: [] };
		const group = this.#group || this.#nextGroup++;
		this.#groups.push(group);
		this.#gathering = gathering;
		let failed: { err: unknown } | undefined;
		try {
			change();
		} catch (err) {
			failed = { err };
		}
		this.#gathering = null;
		this.#endGroup(group);
		// If it threw partway, what it did shows already, so it is saved too.
		const saved = this.#save(ws, gathering.staged);
		return failed ? saved.then(() => Promise.reject(failed.err)) : saved;
	}

	/** Keeps edits that show already: in the journal at once, then in IndexedDB, in one write. */
	#save(ws: string, staged: { op: Op; row: Row }[]): Promise<void> {
		if (!staged.length) return Promise.resolve();
		const key = staged[0].op.opId;
		const kept = journal.keep({
			key,
			ws,
			ops: staged.map((s) => s.op),
			rows: staged.map((s) => s.row),
			schema: SYNC_SCHEMA
		});
		return this.#settle(kept, async () => {
			await local.transaction('rw', local.rows, local.outbox, async () => {
				await local.rows.bulkPut(staged.map(({ row }) => ({ ws, ...row })));
				await local.outbox.bulkAdd(staged.map(({ op }) => ({ ws, op, schema: SYNC_SCHEMA })));
			});
			journal.done(key);
			this.pending += staged.length;
			this.#scheduleFlush();
		});
	}

	/**
	 * Records a local edit. It is kept on this device before it shows (in
	 * the journal at once, then in IndexedDB), so a reload or a closed tab
	 * can never lose it, and sent when possible. Edits apply in the order
	 * made, so two quick edits to one row both count, and fields worked
	 * out from other rows see every earlier edit. The promise settles once
	 * the edit shows and is kept; if the journal could not keep it, once
	 * IndexedDB has it, as flush() waits for. An edit that puts back an earlier
	 * text says so with restore, so that the text's history keeps what it was.
	 */
	mutate(
		ws: string,
		entity: Entity,
		id: string,
		fields: Values | ((replica: Replica) => Values),
		opts: { undoable?: boolean; restore?: boolean } = {}
	): Promise<void> {
		const group = this.#group || this.#nextGroup++;
		let staged: { op: Op; row: Row };
		let kept: boolean;
		try {
			const replica = this.replicas.get(ws);
			if (!replica) throw new Error('That library is not loaded.');
			// Fields that depend on other rows, like a sort key after the last
			// section, are worked out from the replica, which holds every earlier edit.
			const values = typeof fields === 'function' ? fields(replica) : fields;
			const old = replica.get(entity, id);
			staged = replica.prepare(entity, id, values);
			if (opts.restore) staged.op.restore = true;
			const together = this.#gathering?.ws === ws ? this.#gathering : null;
			if (opts.undoable !== false && together?.undoable !== false) {
				const before = old
					? Object.fromEntries(Object.keys(values).map((k) => [k, old.values[k] ?? null]))
					: null;
				const { row, op } = staged;
				this.#undo.push({ ws, entity, id, before, group, after: row.values, hlc: op.hlc });
				this.#trimUndo();
				this.canUndo = true;
			} else {
				// Not undone itself, but part of the step, as the text of an import is.
				const last = this.#undo.at(-1);
				if (last?.group === group) last.hlc = staged.op.hlc;
			}
			if (this.#samples.has(ws)) {
				replica.apply(staged.row);
				return Promise.resolve();
			}
			if (together) {
				replica.apply(staged.row);
				together.staged.push(staged);
				return Promise.resolve();
			}
			kept = journal.keep({
				key: staged.op.opId,
				ws,
				ops: [staged.op],
				rows: [staged.row],
				schema: SYNC_SCHEMA
			});
			replica.apply(staged.row);
		} catch (err) {
			return Promise.reject(err);
		}
		const { op, row } = staged;
		return this.#settle(kept, async () => {
			await local.transaction('rw', local.rows, local.outbox, async () => {
				await local.rows.put({ ws, ...row });
				await local.outbox.add({ ws, op, schema: SYNC_SCHEMA });
			});
			journal.done(op.opId);
			this.pending++;
			this.#scheduleFlush();
		});
	}

	/**
	 * Writes an edit to IndexedDB after every earlier one. An edit the
	 * journal kept is settled already; one it could not keep settles when
	 * the write does, and fails with it.
	 */
	#settle(kept: boolean, write: () => Promise<void>): Promise<void> {
		const next = this.#edits.then(write, write);
		this.#edits = next.catch(() => {});
		if (!kept) return next;
		next.catch((err) =>
			console.warn('Preston: an edit waits in the journal for the next start:', err)
		);
		return Promise.resolve();
	}

	/**
	 * Saves many new rows at once, in one transaction on this device, in
	 * the order given (a project before its sections): what a new project or an
	 * import makes. They are not undone one by one; the caller undoes them as a
	 * whole (deleting the project made).
	 */
	insert(ws: string, rows: { entity: Entity; id: string; values: Values }[]): Promise<void> {
		let prepared: { op: Op; row: Row }[];
		let key = '';
		let kept = false;
		try {
			const replica = this.replicas.get(ws);
			if (!replica) throw new Error('That library is not loaded.');
			prepared = rows.map((r) => replica.prepare(r.entity, r.id, r.values));
			if (this.#gathering?.ws === ws && !this.#samples.has(ws)) {
				for (const p of prepared) replica.apply(p.row);
				this.#gathering.staged.push(...prepared);
				return Promise.resolve();
			}
			if (!this.#samples.has(ws) && prepared.length) {
				key = prepared[0].op.opId;
				kept = journal.keep({
					key,
					ws,
					ops: prepared.map((p) => p.op),
					rows: prepared.map((p) => p.row),
					schema: SYNC_SCHEMA
				});
			}
			for (const { row } of prepared) replica.apply(row);
		} catch (err) {
			return Promise.reject(err);
		}
		if (this.#samples.has(ws)) return Promise.resolve();
		return this.#settle(kept, async () => {
			await local.transaction('rw', local.rows, local.outbox, async () => {
				await local.rows.bulkPut(prepared.map(({ row }) => ({ ws, ...row })));
				await local.outbox.bulkAdd(prepared.map(({ op }) => ({ ws, op, schema: SYNC_SCHEMA })));
			});
			if (key) journal.done(key);
			this.pending += prepared.length;
			this.#scheduleFlush();
		});
	}

	/**
	 * Puts edits the journal kept, and IndexedDB never got (the page went
	 * before it could), into IndexedDB: before the replicas load from it.
	 */
	async #recover() {
		const entries = journal.unfinished();
		if (!entries.length) return;
		await local.transaction('rw', local.rows, local.outbox, async () => {
			for (const e of entries) {
				for (const row of e.rows) {
					const stored = await local.rows.get([e.ws, row.entity, row.id]);
					await local.rows.put({ ...journal.merge(stored, row), ws: e.ws });
				}
				await local.outbox.bulkAdd(e.ops.map((op) => ({ ws: e.ws, op, schema: e.schema })));
			}
		});
		journal.clear(entries.map((e) => e.key));
	}

	#scheduleFlush() {
		clearTimeout(this.#flushTimer);
		this.#flushTimer = setTimeout(() => void this.flush(), 50);
	}

	/** The edits not yet sent, once those on their way into IndexedDB are in. */
	async unsent(): Promise<Pending[]> {
		await this.#edits;
		return local.outbox.orderBy('n').toArray();
	}

	/** Sends unsent edits, oldest first. One tab at a time does this. */
	async flush() {
		if (!this.#running || this.updateRequired) return;
		// Edits on their way into IndexedDB go too.
		await this.#edits;
		const run = async () => {
			let most = PUSH_BATCH;
			// Libraries whose edits are not taken now: the others' still go.
			// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local to this run
			const stuck = new Map<string, unknown>();
			for (;;) {
				const next = local.outbox.orderBy('n').filter((p) => !stuck.has(p.ws));
				const batch = onePush(await next.limit(most).toArray());
				if (batch.length === 0) break;
				const ws = batch[0].ws;
				try {
					await this.#push(ws, batch);
					most = Math.min(PUSH_BATCH, most * 2);
				} catch (err) {
					// Refused whole for one of them: sent in smaller lots until that one is
					// alone, so it can't hold up the rest for good.
					if (unreadable(err) && batch.length > 1) most = batch.length >> 1;
					else if (unreadable(err) && (await this.#takesAny(ws)))
						await this.#refusedAlone(ws, batch[0], (err as ApiError).message);
					else if (oneLibrary(err)) stuck.set(ws, err);
					else throw err;
				}
			}
			for (const err of stuck.values()) throw err;
		};
		this.#busy++;
		try {
			if (navigator.locks) await navigator.locks.request('preston-flush', run);
			else await run();
			this.#online = true;
			this.#waiting = false;
			this.#refusals = 0;
			if (this.#told !== undefined) toasts.dismiss(this.#told);
			this.#told = undefined;
			this.#sendDrafts();
		} catch (err) {
			this.#notSent(err);
		} finally {
			this.#busy--;
			this.pending = await local.outbox.count();
		}
	}

	/** Drafts made here go once the edits before them have. */
	#sendDrafts() {
		local.drafts
			.count()
			.then(async (n) => {
				if (n) await (await import('../drafts/send')).sendDrafts();
			})
			.catch((err) => console.warn('Preston: drafts not sent yet:', err));
	}

	/** Whether the server takes edits for a library at all, asked with none. */
	async #takesAny(ws: string): Promise<boolean> {
		try {
			await this.#send(ws, []);
			return true;
		} catch (err) {
			if (oneLibrary(err)) return false;
			throw err;
		}
	}

	/** Takes back an edit the server could not read, as one it refused, and keeps what it said. */
	async #refusedAlone(ws: string, edit: Pending, message: string) {
		const op = upgrade(edit)!;
		const result: OpResult = { opId: op.opId, status: 'rejected', message };
		await this.#alone(() => this.#answered(ws, [edit], [op], [result]));
		// It did not say what the row holds there, so the copy is made again.
		this.#epoch.delete(ws);
		await local.meta.put({ ws, seq: this.#seq.get(ws) ?? 0 });
		await this.pull(ws);
	}

	#send(ws: string, ops: Op[]) {
		return call(
			api.POST('/libraries/{libraryId}/sync/push', {
				params: { path: { libraryId: ws } },
				body: { schema: SYNC_SCHEMA, ...(this.user ? { user: this.user } : {}), ops }
			})
		);
	}

	async #push(ws: string, batch: Pending[]) {
		// Edits made by an older app are sent in this one's shape; one made
		// by a newer app (in another tab) means this one is out of date.
		const ops = batch.map((p) => upgrade(p));
		if (ops.includes(null)) {
			throw new ApiError('update_required', 'A newer version of Preston made these edits.', 426);
		}
		const sent = ops as Op[];
		const { results } = await this.#send(ws, sent);
		await this.#alone(() => this.#answered(ws, batch, sent, results));
	}

	/**
	 * One at a time, in every tab: taking in the answer to a push, and
	 * replacing the copy (#bootstrap). In between each other, a refused edit
	 * read from the outbox could be put back just after it was taken back,
	 * and stay on this device for good.
	 */
	#alone(run: () => Promise<void>): Promise<void> {
		if (navigator.locks) return navigator.locks.request('preston-settle', run);
		const next = this.#settling.then(run, run);
		this.#settling = next.catch(() => {});
		return next;
	}
	#settling: Promise<unknown> = Promise.resolve();

	async #answered(ws: string, batch: Pending[], sent: Op[], results: OpResult[]) {
		const replica = this.replicas.get(ws);
		const refused: Refused[] = [];
		// Documents whose typing was refused, by `page:<id>` or `section:<id>`.
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local to this push
		const docs = new Set<string>();
		for (const [i, op] of sent.entries()) {
			const result = results[i] as OpResult;
			// What it held is saved in another row, which the next pull brings.
			if (result.status !== 'rejected' || result.code === 'placed_elsewhere') continue;
			refused.push({ op, why: result.message ?? '' });
			const doc = typingIn(op, replica);
			if (doc) docs.add(`${doc.kind}:${doc.id}`);
		}
		// What was written in them is kept before anything is taken back. If it
		// can't be, this throws, and the edits stay in the outbox.
		const kept = refused.length ? await keep(this.user ?? '', ws, refused, replica) : 0;
		await local.transaction('rw', local.rows, local.outbox, async () => {
			for (let i = 0; i < batch.length; i++) {
				const result = results[i] as OpResult;
				if (result.status === 'rejected' && replica) {
					const row = replica.revert(sent[i], result.row);
					if (row === null) await local.rows.delete([ws, sent[i].entity, sent[i].id]);
					else if (row) await local.rows.put({ ws, ...$state.snapshot(row) });
					if (result.code !== 'placed_elsewhere')
						console.warn('Preston: an edit was refused:', result.message);
				}
			}
			await local.outbox.bulkDelete(batch.map((p) => p.n!));
		});
		if (!refused.length) return;
		// The device's copy of these holds the refused typing already, and
		// everything typed after it would build on it and be refused too: their
		// editors build them again from their rows.
		for (const key of docs) resetDoc(key);
		// The edit showed at once and has just been taken back: say so.
		const what = refused.length === 1 ? 'A change' : `${refused.length} changes`;
		this.#say(`${what} could not be saved. ${refused[0].why || NO_REASON}`, kept);
	}

	/** Says that edits were taken back, and where what was written in them went. */
	#say(message: string, kept: number) {
		if (!kept) return toasts.error(message);
		import('../recovered/notice')
			.then((m) => m.sayRecovered(this.user ?? '', message))
			.catch((err) => {
				console.warn('Preston: recovered text waits for the list to read it:', err);
				toasts.error(`${message} What you wrote is kept in Recovered text.`);
			});
	}

	/**
	 * Keeps what was written in a library this person is no longer in and was
	 * never sent: it goes from the device with the library.
	 */
	async keepUnsent(ws: string, edits: Pending[], replica?: Replica) {
		const refused = edits.map((p) => ({
			op: upgrade(p) ?? p.op,
			why: 'You are no longer in this library.'
		}));
		const kept = await keep(this.user ?? '', ws, refused, replica);
		if (kept) this.#say('Some changes were not sent before you left a library.', kept);
	}

	/** Pulls everything after this device's last change number. */
	async pull(ws: string) {
		const replica = this.replicas.get(ws);
		if (!replica || !this.#running || this.updateRequired || this.#samples.has(ws)) return;
		this.#busy++;
		try {
			for (;;) {
				const after = this.#seq.get(ws) ?? 0;
				// The epoch changes when the server is restored from a backup;
				// a copy from before then, or from before epochs, starts again.
				const epoch = this.#epoch.get(ws);
				const page = await call(
					api.GET('/libraries/{libraryId}/sync/changes', {
						params: { path: { libraryId: ws }, query: { after, epoch, schema: SYNC_SCHEMA } }
					})
				);
				const changed: Row[] = [];
				const gone: [string, Entity, string][] = [];
				for (const c of page.changes) {
					const row = replica.remote(c.entity, c.id, c.fields, c.clocks);
					// A document's rows the server merged into one are no use kept.
					const docRows = c.entity === 'section_update' || c.entity === 'page_update';
					if (row && docRows && row.values.deleted_at != null) {
						replica.forget(c.entity, c.id);
						gone.push([ws, c.entity, c.id]);
					} else if (row) changed.push(row);
				}
				await local.transaction('rw', local.rows, local.meta, async () => {
					await local.rows.bulkPut(changed.map((r) => ({ ws, ...$state.snapshot(r) })));
					if (gone.length) await local.rows.bulkDelete(gone);
					await local.meta.put({
						ws,
						seq: page.seq,
						epoch,
						books: $state.snapshot(this.#books.get(ws))
					});
				});
				this.#seq.set(ws, page.seq);
				if (!page.more) break;
			}
			this.#online = true;
		} catch (err) {
			if (err instanceof ApiError && err.status === 410) {
				await this.#bootstrap(ws).catch((e) => this.#failed(e));
			} else {
				this.#failed(err);
			}
		} finally {
			this.#busy--;
		}
	}

	/**
	 * Replaces the replica with the server's copy, then replays this
	 * device's unsent edits on top so none are lost.
	 */
	async #bootstrap(ws: string) {
		const replica = this.replicas.get(ws);
		if (!replica) return;
		this.#busy++;
		try {
			const snap = await call(
				api.GET('/libraries/{libraryId}/sync/bootstrap', {
					params: { path: { libraryId: ws }, query: { schema: SYNC_SCHEMA } }
				})
			);
			await this.#alone(async () => {
				// Those on their way into the outbox too, and any made while it was read.
				let unsent: Pending[];
				let edits: Promise<unknown>;
				do {
					edits = this.#edits;
					await edits;
					unsent = await local.outbox.where('ws').equals(ws).sortBy('n');
				} while (edits !== this.#edits);
				replica.epoch = snap.epoch;
				replica.replaceAll(
					snap.rows.map((r) => ({ entity: r.entity, id: r.id, values: r.fields, clocks: r.clocks }))
				);
				for (const p of unsent) {
					const op = upgrade(p);
					if (!op) continue;
					replica.remote(op.entity, op.id, op.fields, clocksOf(op));
				}
				await local.transaction('rw', local.rows, local.meta, async () => {
					await local.rows.where('ws').equals(ws).delete();
					await local.rows.bulkPut(
						// Every row here was just made from the server's JSON or the outbox's
						// plain copies, so none holds reactive state: the deep copy a snapshot
						// makes of 20,000 rows was a fifth of a first sync, and IndexedDB copies
						// what it stores anyway.
						[...replica.rows.values()].map((r) => ({ ws, ...r }))
					);
					await local.meta.put({
						ws,
						seq: snap.seq,
						epoch: snap.epoch,
						books: snap.books ?? {}
					});
				});
			});
			this.#seq.set(ws, snap.seq);
			this.#copies.add(ws);
			this.#epoch.set(ws, snap.epoch);
			this.#books.set(ws, snap.books ?? {});
			this.#online = true;
			markSynced(ws, snap.rows.length);
			// Drafts of a book this person is no longer in go from the device with it.
			if (await local.draftLists.where('ws').equals(ws).count())
				await (await import('../drafts/keep')).prune(ws);
		} finally {
			this.#busy--;
		}
	}

	/**
	 * Edits that did not go. They are all in the outbox still. When the server
	 * answered and would not take them, the writer is told, once, and they are
	 * sent again later: never quietly left.
	 */
	#notSent(err: unknown) {
		const status = err instanceof ApiError ? err.status : -1;
		const code = err instanceof ApiError ? err.code : '';
		if (status === 401 || ['network', 'other_user', 'update_required'].includes(code))
			return this.#failed(err);
		console.warn('Preston: edits not sent:', err);
		this.#online = true;
		this.#waiting = true;
		this.#refusals++;
		if (status === 429 || status === 503) {
			// It said when to send them again.
			if (this.#refusals === 1)
				toasts.show(
					status === 429
						? 'Preston has saved a great deal in the last hour. Your other changes are kept on this device and go in a few minutes.'
						: `${(err as ApiError).message} Your changes are kept on this device until then.`
				);
			const wait = (err as ApiError).retryAfter ?? 60;
			return this.#reconnect(Math.min(3600, Math.max(5, wait)) * 1000);
		}
		// A server starting again answers so for a moment: the second time is told.
		if (this.#refusals === 2)
			this.#told = toasts.show(
				`Your latest changes are not saved to the server. ${err instanceof ApiError ? err.message : 'Something went wrong on this device.'} They are kept on this device, and Preston keeps trying to send them.`,
				{ tone: 'error', sticky: true, closable: true }
			);
		this.#reconnect(Math.min(60_000, 1000 * 2 ** this.#refusals));
	}

	#failed(err: unknown) {
		if (err instanceof ApiError && err.status === 401) {
			void this.onSignedOut().then((ended) => {
				if (ended) return;
				this.#online = false;
				this.#reconnect();
			});
			return;
		}
		if (err instanceof ApiError && err.code === 'other_user') {
			// Refused whole: these edits are not the new person's to send.
			this.stop();
			this.onOtherUser();
			return;
		}
		if (err instanceof ApiError && err.code === 'update_required') {
			// The push was refused whole, so the outbox still holds it.
			if (!this.updateRequired) {
				this.updateRequired = true;
				this.onUpdateRequired();
			}
			return;
		}
		if (err instanceof ApiError && err.code !== 'network') {
			console.warn('Preston sync:', err.message);
			return;
		}
		this.#online = false;
		this.#reconnect();
	}

	// The socket only says when to pull; everything else is HTTP.

	#connect() {
		if (!this.#running || this.#socket) return;
		const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/v1/sync/ws`;
		const socket = new WebSocket(url);
		this.#socket = socket;
		let opened = false;
		socket.onopen = () => {
			opened = true;
			this.#retry = 0;
			this.#online = true;
			// Catch up on anything missed while disconnected.
			void this.flush();
			for (const ws of this.replicas.keys()) void this.pull(ws);
			this.onNotify();
			this.onSettings();
			this.onThemes(null);
			this.onPeopleChanged();
			// Open documents say again who is in them.
			for (const p of this.#presence.values()) p.rejoin();
		};
		socket.onmessage = (e) => {
			const msg = JSON.parse(e.data) as {
				type: string;
				library?: string;
				seq?: number;
				id?: string;
				doc?: string;
				update?: string;
			};
			if (
				msg.type === 'poke' &&
				msg.library &&
				(msg.seq ?? 0) > (this.#seq.get(msg.library) ?? 0)
			) {
				void this.pull(msg.library);
			} else if (msg.type === 'reset' && msg.library && this.replicas.has(msg.library)) {
				// What this user may see there changed: the pull answers 410
				// and the library loads afresh, rows given and taken alike.
				void this.pull(msg.library);
			} else if (msg.type === 'libraries') {
				this.onLibrariesChanged();
			} else if (msg.type === 'notify') {
				this.onNotify();
			} else if (msg.type === 'settings') {
				this.onSettings();
			} else if (msg.type === 'themes' && typeof msg.id === 'string') {
				this.onThemes(msg.id);
			} else if (msg.type === 'people') {
				this.onPeopleChanged();
			} else if (msg.type === 'presence' && typeof msg.update === 'string') {
				this.#presence.get(`${msg.library}/${msg.doc}`)?.heard(msg.update);
			}
		};
		socket.onclose = () => {
			if (this.#socket === socket) this.#socket = null;
			if (!this.#running) return;
			this.#reconnect();
			// A socket refused says nothing of why, and nothing else may be
			// asking: only an answer can tell that the session has ended.
			if (!opened)
				void call(api.GET('/me')).catch((err) => {
					if (err instanceof ApiError && err.status === 401) this.#failed(err);
				});
		};
	}

	// Presence: devices say over the socket who
	// has a live document open and where their cursor is. One listener per
	// open document, by library/doc.
	#presence = new Map<string, { heard: (update: string) => void; rejoin: () => void }>();

	/**
	 * Opens a document's presence: `heard` gets what other devices say (a
	 * Yjs awareness update, as base64), `rejoin` is asked to say this
	 * device's state again after a reconnect. Returns how to say something
	 * and how to leave.
	 */
	presence(
		ws: string,
		doc: string,
		heard: (update: string) => void,
		rejoin: () => void
	): { say: (update: string) => void; leave: () => void } {
		const key = `${ws}/${doc}`;
		const entry = { heard, rejoin };
		this.#presence.set(key, entry);
		const send = (m: object) => {
			if (this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(JSON.stringify(m));
		};
		return {
			say: (update) => send({ type: 'presence', library: ws, doc, update }),
			leave: () => {
				if (this.#presence.get(key) !== entry) return;
				this.#presence.delete(key);
				send({ type: 'leave', library: ws, doc });
			}
		};
	}

	/** Called when the user's memberships changed on the server. */
	onLibrariesChanged: () => void = () => {};

	/**
	 * Called when the user's notifications changed (a new one, or one read
	 * elsewhere), and on every reconnect in case one was missed.
	 */
	onNotify: () => void = () => {};

	/**
	 * Called when the user's preferences changed on another device, and on
	 * every reconnect, which is also when ones changed offline are sent.
	 */
	onSettings: () => void = () => {};

	/**
	 * Called with a theme's id when the user saved or deleted one of their
	 * custom themes on another device, and with null on every reconnect.
	 */
	onThemes: (id: string | null) => void = () => {};

	/**
	 * Called when someone the user shares a library with changed their
	 * name or picture, and on every reconnect in case that was missed.
	 */
	onPeopleChanged: () => void = () => {};

	#reconnect(delay?: number) {
		clearTimeout(this.#retryTimer);
		if (!this.#running) return;
		const wait = delay ?? Math.min(30_000, 1000 * 2 ** this.#retry++);
		this.#retryTimer = setTimeout(() => {
			if (!this.#socket) this.#connect();
			else void this.flush();
		}, wait);
	}
}

function clocksOf(op: Op): Record<string, string> {
	return Object.fromEntries(Object.keys(op.fields).map((k) => [k, op.hlc]));
}

export const engine = new SyncEngine();
