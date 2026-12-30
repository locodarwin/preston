// The sync engine: keeps every notebook's replica in IndexedDB, sends
// local edits from the outbox, pulls changes when the server pokes, and
// carries on offline.
import { tick } from 'svelte';
import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { api, ApiError, call } from '../api/client';
import type { components } from '../api/schema';
import {
	local,
	once,
	picturesHere,
	type Meta,
	type Pending,
	type StoredRow,
	type TakenBack
} from './db';
import * as journal from './journal';
import { uuid } from '../uuid';
import { draftsOf, type CommentDraft } from './commentDrafts';
import { saveTyping } from './openTexts';
import { DEFAULTS, LISTS, SYNC_SCHEMA, type Entity, type Values } from './entities';
import { deviceClock, instead, rightNow } from './deviceClock';
import type { Made } from './hlc';
import { sayNoRoom } from './noRoom';
import { goesFor, goesOnFrom, onePush, PUSH_BATCH, upgrade, wholeWords } from './outbox';
import { settled as allSettled } from './settled';
import {
	fitted,
	notWritten,
	refusedAgain,
	TAKEN,
	WRITTEN,
	type Line,
	type Sent,
	type Shelf,
	type Stored
} from './states';
import { follow } from './follow';
import { forgetFiles, forgetFilesBut, forgetNoteFiles } from '../fileCache';
import { markSynced } from '../perf';
import { toasts } from '../toasts.svelte';
import {
	Replica,
	redate,
	rowKey,
	stillIn,
	takeBack,
	type Op,
	type OpResult,
	type Part,
	type Row
} from './replica.svelte';
import { goesOn, isAbout, writtenSince, type Step } from './steps';
import { resetDoc } from './docResets.svelte';
import { docKey } from './liveBody';
import { keep, NO_REASON, noteOf, type Refused } from '../recovered/keep';
import type { Restored } from '../recovered/restored';
import { refusedDay, setRefused, setUsedUp, USED_UP } from '../daily/usedUp.svelte';
import { shownName } from '../noteName';
import { makeFirst } from './unmade';
import type { SubnotebookRole } from '../roles';
import { insist } from '../part';
import { Rounds } from '../rounds';
import { isAnothers } from '../owner';

/** Why what was written on a note that has gone is in Recovered text. */
const MOVED_AWAY = 'This note was moved to a place you can’t see, or deleted for good.';

const NO_PLACE = 'What you were writing a comment on is gone.';

type SyncChange = components['schemas']['SyncChange'];

/** How long a refused edit is known, for a window that has been asleep, in milliseconds. */
const REFUSED_FOR = 90 * 24 * 3600 * 1000;

/** How many undo steps are kept: a step is one edit, or a group of them. */
const UNDO_STEPS = 100;

// paused: the server wants a newer app, and nothing is sent until a reload.
// waiting: the server answers but has not taken the last edits, and they are
// sent again in a while.
// unsaved: the last edits are in this page and nowhere else.
export type SyncState = 'synced' | 'syncing' | 'offline' | 'paused' | 'waiting' | 'unsaved';

/** The server read the edits and will not take them, whatever is sent with them. */
const unreadable = (err: unknown) =>
	err instanceof ApiError &&
	(err.status === 413 || ((err.status === 400 || err.status === 422) && !/^http_/.test(err.code)));

/** Something that stands in the way of one notebook's edits, and perhaps not another's. */
const oneNotebook = (err: unknown) =>
	err instanceof ApiError &&
	(unreadable(err) || ![0, 401, 409, 426, 429, 503].includes(err.status));

/** What only this device has after a restore could not be put in Recovered text, so the copy stays. */
class NotKept extends Error {}

/** What else an edit says of itself: see mutate(). */
export interface EditOptions {
	undoable?: boolean;
	restore?: boolean;
	ifBlank?: boolean;
	/** With ifBlank: its history stays, as any other deleted note's does. */
	keepHistory?: boolean;
	typing?: boolean;
	/** Only how a new row starts, whose ID another device works out too: any edit of it wins. */
	starts?: boolean;
	/** What this is a change to, where that is not what the field holds now (Op.was). */
	from?: Values;
	/** What of those words was typed here last (Op.own), by where it is in `from`. */
	own?: Op['own'];
}

type Staged = ReturnType<Replica['prepare']>;

/** Edits made in one go, on their way into IndexedDB. */
interface Writing {
	/** What the journal has them under. */
	key: string;
	ws: string;
	/** Those still to be sent: one the server has taken in meanwhile is no longer among them. */
	ops: Op[];
	/** What they changed. */
	rows: Part[];
	schema: number;
	user?: string;
	/** An edit that this one goes on from, not to be sent any more: the typing before it in one field. */
	over?: string;
}

/** How long until what could not be written is tried again, in milliseconds: twice as late each time. */
const WRITE_AGAIN = 500;
const WRITE_LATEST = 30_000;

/**
 * When typing in a field is sent, in milliseconds: this long after its last save, and this
 * long after the first that was not sent, if whoever types it does not pause.
 */
const TYPED_PAUSE = 1000;
const TYPED_LATEST = 5000;

/** How long an edit that is only in the page may take to reach the server before that is said, in milliseconds. */
const SENT_WITHIN = 2000;
/** How often it is looked whether all that was made here is on the server, for who waits for that. */
const LOOKS_AGAIN = 1000;

/** Whether something was done. */
const SAID = [() => true, () => false] as const;

/** A stretch of a text as the server counts it, in whole letters, where it is stored as `now`. */
export function lettersIn(
	from: string,
	own: [number, number],
	now = from.trim()
): [number, number] {
	const lead = from === now ? 0 : from.length - from.trimStart().length;
	return own.map((at) => [...now.slice(0, Math.max(0, at - lead))].length) as [number, number];
}

/** What this page has taken in and IndexedDB has not. */
interface Owed {
	/** Rows to be written as the replica has them by then, or taken out if it has them no more. */
	rows: Map<string, readonly [entity: Entity, id: string]>;
	/** Edits that are done with, by op: the server has them, or they are in Recovered text. */
	edits: Set<string>;
	/** Notes that have gone, with their attachments: whatever is kept of those here goes. */
	notes: Map<string, string[]>;
	/** Edits the server refused, for every window to undo; and any it took after all. */
	back: Set<TakenBack>;
	taken: Set<string>;
	/**
	 * The server's whole copy is still to be written. Until then the old one stays with
	 * its edits: opened again, the app must find in it all that it did (#bootstrap).
	 */
	whole?: true;
}

type WsPart = Part & { ws: string };
/** A row's key in IndexedDB. */
type Key = [ws: string, entity: Entity, id: string];

class SyncEngine {
	replicas = new SvelteMap<string, Replica>();
	pending = $state(0);
	/** True once the server has asked for a newer app; nothing syncs until a reload. */
	updateRequired = $state(false);
	#busy = $state(0);
	#online = $state(true);
	/** Whether the server took the last edits sent, or answered and did not. */
	#sent = $state.raw<Sent>(TAKEN);
	/** While it is full, a copy from before a restore of the server stays: what is only in it could not be kept. */
	#shelf = $state<Shelf>('has room');
	/** How many edits that can't be written to IndexedDB now wait to be sent (#queue). */
	#unwritten = $state(0);
	/** Since when some of those are in this page only, the journal having no room for them either. */
	#unsavedSince = $state<number | null>(null);
	/** Whether signing out here would lose that. */
	get notKept() {
		return this.#shelf === 'full';
	}
	state: SyncState = $derived(
		this.#unsavedSince !== null
			? 'unsaved'
			: this.updateRequired
				? 'paused'
				: !this.#online
					? 'offline'
					: this.#sent.is === 'refused' || this.#shelf === 'full' || this.#unwritten > 0
						? 'waiting'
						: this.#busy > 0
							? 'syncing'
							: 'synced'
	);

	/** Goes up each time the server is reached again, which may be another version of it by then. */
	reached = $state(0);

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
	/** Said with each edit kept here: whoever made it. */
	get #by() {
		return { schema: SYNC_SCHEMA, user: this.user ?? undefined };
	}
	/**
	 * The browser signed in as someone else since: the page must start again, once
	 * what was typed here is saved. Nothing goes until it has.
	 */
	onOtherUser: () => void = () => this.stop();

	#clock = deviceClock;
	/** This device, as the clocks of its edits name it. */
	get device() {
		return this.#clock.device;
	}
	#line: Line | null = null;
	#retry = 0;
	#retryTimer: ReturnType<typeof setTimeout> | undefined;
	#flushTimer: ReturnType<typeof setTimeout> | undefined;
	#running = false;
	/** Whether it syncs: started, and not stopped since (signing out stops it). */
	get running() {
		return this.#running;
	}
	#seq = new Map<string, number>();
	// The notebooks with a copy from the server (see hasCopy), apart from
	// #seq so that what waits for a copy hears when one arrives, and not
	// at every pull.
	#copies = new SvelteSet<string>();
	// The sync epoch each notebook's copy came with (see pull).
	#epoch = new Map<string, string>();
	// The role this person was given in each subnotebook they were given one in. It
	// comes with a notebook's copy, which is made again when any of it changes.
	#subnotebooks = new SvelteMap<string, Record<string, SubnotebookRole>>();
	/** What they were given in a subnotebook themselves; subnotebookRole.ts says what they are there. */
	givenIn(ws: string, subnotebookId: string): SubnotebookRole | undefined {
		return this.#subnotebooks.get(ws)?.[subnotebookId];
	}
	/** What fails just after it, begun without a connection, waits a second and not the whole back-off. */
	#onlineListener = () => {
		this.#retry = 0;
		this.#reconnect(0);
	};
	/** A phone may stop an app put aside, so what was typed goes at once (openTexts.ts saves it first). */
	#asideListener = () => {
		if (this.#typing && document.visibilityState === 'hidden') this.#scheduleFlush();
	};

	/** Loads and syncs the given notebooks, and stays connected. */
	async start(notebookIds: string[]) {
		this.#running = true;
		this.#asked = '';
		window.addEventListener('online', this.#onlineListener);
		globalThis.document?.addEventListener('visibilitychange', this.#asideListener);
		await this.#recover();
		await this.setNotebooks(notebookIds);
		await this.#recount();
		this.#watchRefused();
		this.#watchLeft();
		this.#connect();
		void this.flush();
	}

	/** Disconnects and forgets everything in memory. */
	stop() {
		this.#running = false;
		window.removeEventListener('online', this.#onlineListener);
		globalThis.document?.removeEventListener('visibilitychange', this.#asideListener);
		clearTimeout(this.#retryTimer);
		clearTimeout(this.#flushTimer);
		this.#typedGoes();
		this.#typing = null;
		this.#flushTimer = undefined;
		clearTimeout(this.#leaveTimer);
		clearTimeout(this.#commentsTimer);
		clearTimeout(this.#pullTimer);
		this.#retry = 0;
		this.#pullTries = 0;
		this.#refusedElsewhere?.();
		this.#refusedElsewhere = undefined;
		this.#leftElsewhere?.();
		this.#leftElsewhere = undefined;
		this.#undoneTo.clear();
		this.#line?.socket.close();
		this.#line = null;
		this.replicas.clear();
		this.#loading.clear();
		this.#samples.clear();
		this.#seq.clear();
		this.#copies.clear();
		this.#epoch.clear();
		this.#subnotebooks.clear();
		this.#apart.clear();
		this.#owed.clear();
		this.#behind.clear();
		this.#shelf = 'has room';
		// The journal has them still, for the next start.
		this.#queue = [];
		this.#hold();
		this.#written();
		this.#tally();
		this.#forgetSteps(() => true);
		this.pending = 0;
	}

	/**
	 * Makes the replicas match the user's notebooks: loads new ones, drops
	 * (and deletes locally) ones they no longer belong to, including any this
	 * device still holds from before they were removed while it was closed.
	 */
	async setNotebooks(ids: string[]) {
		this.#theirs = new Set(ids);
		// What was typed a moment ago in one they are no longer in is kept with the rest.
		if ([...this.replicas.keys()].some((ws) => !ids.includes(ws))) saveTyping(true);
		// Edits on their way into IndexedDB are in it first.
		await this.#edits;
		const held = await local.meta.toCollection().primaryKeys();
		const going = [...new Set([...this.replicas.keys(), ...held])].filter(
			(ws) => !ids.includes(ws) && !this.#samples.has(ws) && !this.#leaving.has(ws)
		);
		// One they left, or one that a restore of the server took, whose words are to be
		// kept: only the server can say which, so offline they wait for its word.
		const epoch = going.length ? await this.epochNow() : null;
		for (const ws of going) {
			this.#apart.add(ws);
			if (epoch === null) {
				this.#leaveLater(10_000, () => this.onNotebooksChanged());
				continue;
			}
			const meta = await local.meta.get(ws);
			const replica = this.replicas.get(ws);
			const seq = this.#seq.get(ws) ?? meta?.seq ?? 0;
			this.replicas.delete(ws);
			this.#loading.delete(ws);
			this.#seq.delete(ws);
			this.#copies.delete(ws);
			this.#epoch.delete(ws);
			this.#owed.delete(ws);
			this.#undoneTo.delete(ws);
			this.#behind.delete(ws);
			this.#subnotebooks.delete(ws);
			this.#forgetSteps((s) => s.ws === ws);
			const was = replica?.epoch || meta?.epoch || meta?.was || '';
			const restored = !!was && !!epoch && was !== epoch ? { was, epoch, seq } : null;
			const leaving = this.#leave(ws, replica, restored)
				.then(() => void this.#apart.delete(ws))
				.catch((err) => this.#stays(err))
				.finally(() => this.#leaving.delete(ws));
			this.#leaving.set(ws, leaving);
			// A whole notebook of words takes a while to keep, and the app is of use meanwhile.
			if (!restored) await leaving;
		}
		await Promise.all(
			ids
				.filter((ws) => !this.replicas.has(ws))
				.map(async (ws) => {
					// It is back while its copy was being let go of.
					await this.#leaving.get(ws);
					this.#apart.delete(ws);
					if (!this.replicas.has(ws)) await this.#loadOnce(ws);
				})
		);
	}

	#loading = new Map<string, Promise<void>>();
	/**
	 * Loads a notebook, once though its place in the list is looked at again meanwhile. Two
	 * copies on their way at once would each be taken for the newest there is.
	 */
	#loadOnce(ws: string): Promise<void> {
		const under = this.#loading.get(ws);
		if (under) return under;
		const load = this.#load(ws).finally(() => {
			if (this.#loading.get(ws) === load) this.#loading.delete(ws);
		});
		this.#loading.set(ws, load);
		return load;
	}

	/** The notebooks this person is in, loaded or not. */
	#theirs: ReadonlySet<string> = new Set();
	isIn = (ws: string) => this.#theirs.has(ws);

	/** Notebooks they are not in whose copy is here still: what is in them can't be sent. */
	#apart = new Set<string>();
	#leaving = new Map<string, Promise<void>>();
	#leaveTimer: ReturnType<typeof setTimeout> | undefined;

	#leaveLater(wait: number, run: () => void) {
		clearTimeout(this.#leaveTimer);
		this.#leaveTimer = setTimeout(() => {
			if (this.#running) run();
		}, wait);
	}

	/** The server's sync epoch, or null when it can't be asked. Another one means it was restored. */
	async epochNow(): Promise<string | null> {
		try {
			return (await call(api.GET('/auth/state'))).epoch ?? '';
		} catch {
			return null;
		}
	}

	/** Settles once what was to be kept of the notebooks that are gone is kept, or could not be. */
	async kept(): Promise<void> {
		await Promise.all(this.#leaving.values());
	}

	/**
	 * Deletes the copy of a notebook that this person is not in, once what is to be kept
	 * of it is kept: more than what was not sent, if the server was restored since. Cut
	 * short, it is done again at the next start, and nothing is kept twice.
	 */
	async #leave(
		ws: string,
		replica: Replica | undefined,
		restored: { was: string; epoch: string; seq: number } | null
	) {
		const unsent = await this.#waitingIn(ws);
		if (unsent.length || restored) {
			if (!replica) {
				replica = new Replica(ws, this.#clock);
				replica.replaceAll(await local.rows.where('ws').equals(ws).toArray());
			}
			if (restored) {
				const m = await import('../recovered/restored');
				const done = m.sayWorking();
				try {
					const { user, device } = this;
					const before = { user: user ?? '', ws, replica, rows: null, device, ...restored };
					const found = new m.Restored(before);
					await this.#keeping(() => found.take(unsent));
					// They are in it after all, as of a moment ago.
					if (found.held?.notebook === 'open')
						return this.#leaveLater(1000, () => this.onNotebooksChanged());
					m.sayRestored(before.user, restored.epoch, found);
					this.#shelf = fitted(this.#shelf);
				} finally {
					done();
				}
			} else await this.keepUnsent(ws, unsent, replica);
		}
		// Anyone else's pictures here are not this person's to do away with.
		if ((await picturesHere(ws, this.user ?? '')).length)
			await (await import('./pictures')).leaveNotes(ws, 'all', replica);
		// While the copy can still say what they are on.
		await this.keepComments();
		const { meta, rows, outbox, takenBack, written, histories } = local;
		const tables = [rows, takenBack, written, histories];
		await local.transaction('rw', [meta, outbox, ...tables], async () => {
			await meta.delete(ws);
			const mine = outbox.where('ws').equals(ws);
			await mine.filter((p) => this.#isMine(p.user)).delete();
			for (const table of tables) await table.where('ws').equals(ws).delete();
		});
		this.#unqueue(
			ws,
			unsent.map((p) => p.op.opId)
		);
		void forgetFiles(ws);
	}

	/** Runs what puts words in Recovered text, and tells no room there from no answer. */
	async #keeping<T>(run: () => Promise<T>): Promise<T> {
		try {
			return await run();
		} catch (err) {
			throw err instanceof ApiError ? err : new NotKept('Not kept', { cause: err });
		}
	}

	/** What was in a notebook that is gone could not be kept now: its copy waits for another try. */
	#stays(err: unknown) {
		console.warn('Preston: the copy of a notebook that is gone stays for now:', err);
		if (err instanceof ApiError)
			this.#leaveLater(30_000, () => void this.setNotebooks([...this.replicas.keys()]));
		else this.#noRoom(err instanceof NotKept);
	}

	/** Edits that wait to be sent. */
	async #countPending(): Promise<number> {
		const queued = this.#queued().filter(this.#goes).length;
		return queued + (await local.outbox.filter(this.#goes).count());
	}

	async #recount() {
		let edits: Promise<unknown>;
		do {
			edits = this.#edits;
			const count = await this.#countPending();
			// An edit made while they were counted has been added, and may not be in it.
			if (edits === this.#edits) this.pending = count;
		} while (edits !== this.#edits);
	}

	/** A notebook's edits that wait to be sent, in the order made, with those that can't be written yet. */
	async #waitingIn(ws: string): Promise<Pending[]> {
		// The queue first: an edit leaves it once it is in the outbox.
		const queued = this.#queued(ws);
		return once([...(await local.outbox.where('ws').equals(ws).sortBy('n')), ...queued]);
	}

	/**
	 * What is still to be written, by notebook. A write that fails is not made up for by
	 * what comes next: the replica has the rows already, or has let go of them. So
	 * they stay here until they are in IndexedDB, and go with the next write.
	 */
	#owed = new Map<string, Owed>();
	#owedOf(ws: string): Owed {
		let owed = this.#owed.get(ws);
		if (!owed) {
			const [rows, notes] = [new Map(), new Map()];

			owed = { rows, notes, edits: new Set(), back: new Set(), taken: new Set() };
			this.#owed.set(ws, owed);
		}
		return owed;
	}
	#owe(ws: string, rows: { entity: Entity; id: string }[]) {
		const owed = this.#owedOf(ws).rows;
		for (const { entity, id } of rows) owed.set(rowKey(entity, id), [entity, id]);
	}
	/**
	 * Edits that went to Recovered text with their notes. A window that was asleep may show
	 * them still when it wakes, and by then the notes may be back. `at` is the change number
	 * by which they had gone, or the one before that when only a refusal says so.
	 */
	#putAway(ws: string, at: number, { edits, back }: { edits: string[]; back: TakenBack[] }) {
		for (const t of back) this.#owedOf(ws).back.add({ ...t, away: at });
		this.#finish(ws, edits);
	}
	/** Edits that are done with: they are not sent again, and leave the outbox with the next write. */
	#finish(ws: string, ops: Iterable<string>) {
		const { edits } = this.#owedOf(ws);
		const done = [...ops];
		for (const op of done) edits.add(op);
		this.#unqueue(ws, done);
	}
	/** Whether an edit is in the outbox only because it could not be taken out. */
	#isDone = (p: Pending) => !!this.#owed.get(p.ws)?.edits.has(p.op.opId);

	/**
	 * Writes what is owed, and how far the copy goes with it. Another window may have
	 * written more than this one has heard of. So only what is newer goes into a row, and
	 * where the copy here goes further already, it stays at that, and no row comes
	 * back that has been taken out of it. Returns how far the copy had come, or nothing
	 * when another window deleted it: some rows are no copy, so none are written then.
	 */
	async #store(ws: string, to?: Meta): Promise<Meta | undefined> {
		const replica = this.replicas.get(ws);
		const { rows, meta, outbox, takenBack } = local;
		const epoch = this.#epoch.get(ws);
		const at = to?.seq ?? this.#seq.get(ws) ?? 0;
		let had: Meta | undefined;
		await this.#paid(ws, async (owed) => {
			await local.transaction('rw', rows, meta, outbox, takenBack, async () => {
				if (isAnothers(this.user)) return;
				if (owed.notes.size) await this.#clearNotes(ws, owed.notes, replica);
				// Whichever window made them, the rows are put right as they are stored.
				if (owed.back.length) await this.#takeBackStored(owed.back);
				await this.#tellRefused(owed);
				had = await meta.get(ws);
				const isAhead = !!had?.epoch && !!epoch && (had.epoch !== epoch || had.seq > at);
				const keys = (replica && had ? owed.rows : []).map(
					([, [entity, id]]) => [ws, entity, id] as Key
				);
				const stored = await rows.bulkGet(keys);
				const put: StoredRow[] = [];
				const out: Key[] = [];
				for (const [i, key] of keys.entries()) {
					const row = replica!.get(key[1], key[2]);
					const old = stored[i];
					if (!row) out.push(key);
					else if (old || !isAhead)
						put.push({ ...journal.merge(old, $state.snapshot(row) as Row), ws });
				}
				await rows.bulkPut(put);
				if (out.length) await rows.bulkDelete(out);
				await this.#takeOut(ws, owed.edits);
				// What came between how far the stored copy goes and what this window has just heard
				// is not in it, when another window put an older one there. Then it stays at that.
				const isWhole = !to?.epoch || (this.#seq.get(ws) ?? 0) <= (had?.seq ?? 0);
				if (had && to && !isAhead && isWhole) await meta.put(to);
			});
		});
		return had;
	}

	/**
	 * The same for what the server has said of edits sent. No room for it here is no
	 * reason to hold up the rest: it is owed, and written in a while.
	 */
	async #storeOrLater(ws: string, to?: Meta) {
		try {
			await this.#store(ws, to);
			if (!this.#queue.length) this.#written();
		} catch (err) {
			console.warn('Preston: what the server said could not be written yet:', err);
			this.#writeLater();
		}
	}

	/**
	 * Notes refused edits for every window to undo, in the write that undoes them in the
	 * rows: were this window to close then, the others still would.
	 */
	async #tellRefused({ back, taken }: { back: TakenBack[]; taken: string[] }) {
		// One can be sent twice (journal.ts), and taken the second time.
		if (taken.length) await local.takenBack.where('edit.opId').anyOf(taken).delete();
		if (back.length) await local.takenBack.bulkAdd(back);
	}

	/** Takes notes that have gone out of the rows, with what any window wrote on them. */
	async #clearNotes(ws: string, notes: ReadonlyMap<string, unknown>, replica?: Replica) {
		const isOn = (id: unknown) => typeof id === 'string' && notes.has(id);
		const all = await local.rows.where('ws').equals(ws).toArray();
		await local.rows.bulkDelete(
			all
				.filter((r) => isOn(r.entity === 'note' ? r.id : r.values.note_id))
				// It may have come back since.
				.filter((r) => !replica?.get(r.entity, r.id))
				.map((r) => [ws, r.entity, r.id] as [string, Entity, string])
		);
		const refused = local.takenBack.where('ws').equals(ws);
		await refused.filter((t) => isOn(t.note)).delete();
	}

	/** Takes edits that are done with out of the outbox. */
	async #takeOut(ws: string, edits: string[]) {
		if (!edits.length) return;
		const done = new Set(edits);
		const those = local.outbox.where('ws').equals(ws);
		await those.filter((p) => done.has(p.op.opId)).delete();
	}

	/** Runs a write of all that is owed. What came to be owed during it still is, after. */
	async #paid(
		ws: string,
		write: (owed: {
			rows: [string, readonly [Entity, string]][];
			notes: Map<string, string[]>;
			edits: string[];
			back: TakenBack[];
			taken: string[];
		}) => Promise<unknown>
	) {
		const owed = this.#owedOf(ws);
		const { rows, notes, edits, back, taken } = owed;
		const paid = {
			rows: [...rows],

			notes: new Map(notes),
			edits: [...edits],
			back: [...back],
			taken: [...taken]
		};
		await write(paid);
		delete owed.whole;
		for (const [key, row] of paid.rows) if (rows.get(key) === row) rows.delete(key);
		for (const [id, files] of paid.notes) if (notes.get(id) === files) notes.delete(id);
		for (const op of paid.edits) edits.delete(op);
		for (const t of paid.back) back.delete(t);
		for (const op of paid.taken) taken.delete(op);
		if (![rows, notes, edits, back, taken].some((x) => x.size)) this.#owed.delete(ws);
		if (paid.notes.size) void this.#forgetNotes(ws, paid.notes);
	}

	/** Undoes refused edits of one notebook in the rows as they are stored, inside a transaction. */
	async #takeBackStored(back: TakenBack[]) {
		const keyOf = ({ ws, edit }: TakenBack) =>
			[ws, edit.entity, edit.id] as [string, Entity, string];
		const keys = new Map(back.map((t) => [keyOf(t).join('/'), keyOf(t)]));
		const stored = await local.rows.bulkGet([...keys.values()]);
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local to this write
		const rows = new Map<string, Row | null | undefined>(
			[...keys.keys()].map((key, i) => [key, stored[i]])
		);
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local to this write
		const changed = new Set<string>();
		for (const t of back) {
			const key = keyOf(t).join('/');
			const row = rows.get(key);
			const next = row && settled(row, t);
			if (!row || next === undefined) continue;
			rows.set(key, t.lacking ? null : next);
			changed.add(key);
		}
		const put: StoredRow[] = [];
		const out: [string, Entity, string][] = [];
		for (const key of changed) {
			const row = rows.get(key);
			if (row) put.push({ ...row, ws: back[0].ws });
			else out.push(keys.get(key)!);
		}
		await local.rows.bulkPut(put);
		await local.rows.bulkDelete(out);
	}

	/**
	 * Undoes refused edits in what this window holds, and has the editors of the texts they
	 * were in build those again: what is typed after a refused word builds on it, and would
	 * be refused too. A text that never had them is left as it is, with whatever is
	 * being typed in it. Says which edits it had. `sure` when the server has just said it.
	 */
	#undoHere(replica: Replica, back: TakenBack[], sure: boolean): TakenBack[] {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local to this run
		const docs = new Set<string>();
		const had = back.filter((t) => {
			const { entity, id } = t.edit;
			const row = replica.get(entity, id);
			if (!row) return false;
			const next = settled(row, t);
			const isIn = next !== undefined;
			if (t.redated) {
				this.#clock.wasSent(t.edit.hlc, t.redated);
				if (next) replica.apply(next);
				for (const s of this.#undo)
					if (s.hlc === t.edit.hlc) [s.hlc, s.made] = [t.redated, undefined];
				return isIn;
			}
			if (!isIn && !(sure && t.lacking)) return false;
			// Taking out one edit alone would leave the rest of the row as if it were there.
			if (t.lacking) replica.forget(entity, id);
			else replica.revert(t.edit, t.server);
			if (isIn && entity === 'note_update' && t.note) docs.add(docKey(t.note));
			return true;
		});
		for (const key of docs) resetDoc(key);
		return had;
	}

	/** The last refused edit undone in this window's copy of each notebook (TakenBack.n). */
	#undoneTo = new Map<string, number>();
	#refusedElsewhere: (() => void) | undefined;
	/** Hears at once of the edits another window was refused. */
	#watchRefused() {
		this.#refusedElsewhere?.();
		this.#refusedElsewhere = follow(
			async () => local.takenBack.orderBy('n').last(),
			() => {
				for (const ws of this.replicas.keys())
					void this.#undoRefused(ws)
						.then((again) => (again ? this.pull(ws) : undefined))
						.catch((err) => console.warn('Preston: refused edits not undone yet:', err));
			},
			(err) => console.warn('Preston: refused edits are not followed:', err)
		);
	}

	/**
	 * Undoes in this window what any window of this device was refused since it last
	 * looked. True when the notebook's copy has to be made again, which a pull does.
	 */
	async #undoRefused(ws: string, replica = this.replicas.get(ws)): Promise<boolean> {
		const isFresh = (t: TakenBack) => t.n! > (this.#undoneTo.get(ws) ?? 0);
		const all = await local.takenBack.where('ws').equals(ws).filter(isFresh).toArray();
		if (!replica || !all.length) return false;
		// A note that is not there goes with all on it, and what is being written there now.
		const away = all.flatMap(({ edit, lacking }) => {
			const row = lacking && edit.entity === 'note' ? replica.get('note', edit.id) : undefined;
			return row && takeBack(row, edit, undefined) !== undefined ? [edit.id] : [];
		});
		// A day that another window could not make goes on in the next, with what is written here.
		const days = await this.#daysOn(ws, [], away, replica);
		const kept = await this.#keepFrom(ws, new Set(away), replica, days?.isAlong);
		const fresh = all.filter(isFresh).sort((a, b) => a.n! - b.n!);
		if (!fresh.length) return false;
		this.#undoneTo.set(ws, fresh.at(-1)!.n!);
		days?.goOn(kept.along);
		const left = away.flatMap((id) => this.#letGo(ws, id, replica));
		this.#putAway(ws, this.#seq.get(ws) ?? 0, kept);
		const had = this.#undoHere(replica, fresh, false);
		this.#daysGone(left);
		const others = left.filter((r) => !days?.isOf(r));
		this.#closed(ws, others, kept.words);
		// What this window wrote before it heard may have them in it again.
		if (had.length || away.length) {
			const write = async () => {
				await local.transaction('rw', local.rows, () => this.#takeBackStored(had));
				if (away.length) await this.#store(ws);
			};
			this.#edits = this.#edits
				.then(write, write)
				.catch((err) => console.warn('Preston: refused edits are undone at the next start:', err));
		}
		// Notes that this window has though it knows of what came after they went are back, and
		// so is all on them. One that does not hears it with the next pull.
		const seq = this.#seq.get(ws) ?? 0;
		const again = fresh.some(
			(t) =>
				t.unsaid ||
				(t.away !== undefined && seq > t.away && (had.includes(t) || away.includes(t.edit.id)))
		);
		if (again) this.#epoch.delete(ws);
		return again;
	}

	/** Notebooks whose last pull did not end well, to be tried again. */
	#behind = new Set<string>();
	/** Whether there is news in it that this device could not fetch. */
	isBehind(ws: string): boolean {
		return this.#behind.has(ws);
	}
	#pullTimer: ReturnType<typeof setTimeout> | undefined;
	#pullTries = 0;
	/**
	 * A notebook could not be fetched. A server that answered, but with a fault of its own or
	 * that it is too busy, is asked again: soon, then ever later. The connection is there, so
	 * nothing else would, until the next change of someone's.
	 */
	#notPulled(err: unknown) {
		if (!(err instanceof ApiError) || (err.status < 500 && err.status !== 429))
			return this.#failed(err);
		console.warn('Preston: asked again later:', err);
		clearTimeout(this.#pullTimer);
		const wait = Math.min(60_000, 1000 * 2 ** this.#pullTries++);
		this.#pullTimer = setTimeout(
			() => {
				for (const ws of this.#behind) void this.pull(ws);
			},
			Math.max(wait, (err.retryAfter ?? 0) * 1000)
		);
	}
	#pulled(ws: string) {
		this.#behind.delete(ws);
		if (this.#behind.size) return;
		clearTimeout(this.#pullTimer);
		this.#pullTries = 0;
	}

	/** Says, once, that Recovered text can't be added to, and tries again in a while. */
	#noRoom(restored: boolean) {
		const isSaid = this.#shelf !== 'has room';
		this.#shelf = 'full';
		this.#leaveLater(60_000, () => {
			void this.setNotebooks([...this.replicas.keys()]);
			for (const ws of this.replicas.keys()) void this.pull(ws);
		});
		if (isSaid) return;
		toasts.show(
			`${restored ? 'The server was restored from an earlier backup. Newer writing on this device' : 'Writing on this device, from a notebook you are no longer in,'} could not be put in Recovered text. This device may be out of room. The writing stays here for now: free up some space, then reload Preston.`,
			{ tone: 'error', sticky: true, closable: true }
		);
	}

	replica(ws: string | undefined): Replica | undefined {
		return ws ? this.replicas.get(ws) : undefined;
	}

	/**
	 * Whether this device holds a copy of the notebook from the server:
	 * one kept from an earlier visit, or a first sync done. A replica is
	 * empty until then.
	 */
	hasCopy(ws: string): boolean {
		return this.#copies.has(ws) || this.#samples.has(ws);
	}

	// Sample notebooks, for the style guide: held in memory only, so the
	// components that show them work as usual while nothing done to them is
	// saved on the device or sent.
	#samples = new Set<string>();

	/** Makes a sample notebook from rows; see #samples. */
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
		const [meta, rows, unsent] = await local.transaction(
			'r',
			[local.meta, local.rows, local.outbox],
			async () =>
				[
					await local.meta.get(ws),
					await local.rows.where('ws').equals(ws).toArray(),
					await local.outbox.where('ws').equals(ws).sortBy('n')
				] as const
		);
		replica.epoch = meta?.epoch ?? meta?.was ?? '';
		replica.replaceAll(rows);
		// The rows can lack an edit that waits to be sent: another window may have put the
		// server's copy in their place just as it was made.
		for (const p of unsent) {
			const op = this.#isMine(p.user) && !this.#isDone(p) ? upgrade(p) : null;
			if (op) replica.remote(op.entity, op.id, op.fields, clocksOf(op));
		}
		for (const w of this.#queue) if (w.ws === ws) this.#showQueued(w, replica);
		// A window that had not heard of a refusal may have put its row back since.
		await this.#undoRefused(ws, replica);
		this.replicas.set(ws, replica);
		const old = Date.now() - REFUSED_FOR;
		void local.takenBack
			.where('ws')
			.equals(ws)
			.filter((t) => t.at < old)
			.delete()
			.catch((err) => console.warn('Preston: old refusals stay for now:', err));
		if (meta) {
			this.#seq.set(ws, meta.seq);
			this.#copies.add(ws);
			if (meta.subnotebooks) this.#subnotebooks.set(ws, meta.subnotebooks);
			if (meta.epoch) this.#epoch.set(ws, meta.epoch);
			void this.pull(ws);
		} else {
			await this.#inTurn(ws, () => this.#bootstrap(ws).catch((err) => this.#notPulled(err)));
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

	/** The field being typed in was left: what is typed there next is another step. */
	typed() {
		delete this.#undo.at(-1)?.typed;
		// Nothing more is coming, so it goes now.
		if (this.#typing) this.#edits.then(() => this.#scheduleFlush());
		this.#typing = null;
	}

	/** Forgets steps about what this device no longer has. */
	#forgetSteps(which: (s: Step) => boolean) {
		this.#undo = this.#undo.filter((s) => !which(s));
		const left = new Set(this.#undo.map((s) => s.group));
		// One being made now has its steps still to come.
		for (const group of this.#undone.keys())
			if (!left.has(group) && !this.#groups.includes(group)) this.#undone.delete(group);
		this.canUndo = this.#undo.length > 0;
	}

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
		// What was written since a clock that was ahead was set right is dated before them.
		const steps = this.#undo
			.filter((s) => s.group === last.group)
			.map((s) => ({ ...s, hlc: this.#clock.meant(s.hlc, s.made) }));
		if (writtenSince(steps, (ws) => this.replicas.get(ws))) return false;
		return this.#undoGroup(last.group);
	}

	async #undoGroup(group: number): Promise<boolean> {
		const steps = this.#undo.filter((s) => s.group === group).reverse();
		if (!steps.length) return false;
		this.#undo = this.#undo.filter((s) => s.group !== group);
		this.canUndo = this.#undo.length > 0;
		// Deleted at one time, so the trash brings back a note with those under it.
		const deleted = { deleted_at: rightNow() };
		for (const ws of new Set(steps.map((s) => s.ws)))
			await this.together(
				ws,
				() => {
					for (const s of steps)
						if (s.ws === ws)
							// A list may hold what others put in it since, which is not this step's to take out.
							void this.mutate(ws, s.entity, s.id, s.before ?? deleted, {
								from: s.after,
								// A field made empty that someone filled in elsewhere stays.
								ifBlank: !s.before && s.entity === 'note_field' && !s.after.value
							});
				},
				{ undoable: false }
			);
		const undone = this.#undone.get(group);
		this.#undone.delete(group);
		await undone?.(deleted.deleted_at);
		return true;
	}

	/** Edits being gathered by together(), until its change returns. */
	#gathering: { ws: string; undoable: boolean; staged: Staged[] } | null = null;

	/**
	 * Runs edits that belong together and saves them in one write, so this
	 * device keeps all of them or none: a note moved takes those under it along.
	 * The change is not async:
	 * only what it does before it returns is in the write. Each edit shows as
	 * it is made, and one undo reverses them all, unless undoable is false.
	 * Settles as mutate() does; so does each edit's own promise, but at once.
	 */
	together(ws: string, change: () => void, opts: { undoable?: boolean } = {}): Promise<void> {
		// Inside another: part of the same write.
		if (this.#gathering) {
			if (this.#gathering.ws !== ws)
				return Promise.reject(new Error('Edits saved together must be in one notebook.'));
			change();
			return Promise.resolve();
		}
		if (!this.replicas.get(ws))
			return Promise.reject(new Error('This notebook has not loaded yet.'));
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

	/** Keeps edits: in the journal at once, before they show, then in IndexedDB, in one write. */
	#save(ws: string, staged: Staged[], show = () => {}, over?: string): Promise<void> {
		if (!staged.length) return Promise.resolve();
		// One still in the queue goes for this one, which is then a change to what that was.
		// One that is being written or sent just now stays, and this is a change to it.
		const waits = over ? this.#queue.find((w) => w.ops.some((op) => op.opId === over)) : undefined;
		const before = waits?.ops.find((op) => op.opId === over);
		const later = staged[0].op;
		const own = later.was && { was: later.was, own: later.own };
		const isOnItsWay =
			!!before && (this.#going.has(before.opId) || this.#beingPut.has(before.opId));
		const isGone = !own || (!!before && !isOnItsWay && goesFor(later, before));
		if (isGone && own) goesOnFrom(later, before!);
		const entry: Writing & { by: string } = {
			key: staged[0].op.opId,
			ws,
			ops: staged.map((s) => s.op),
			rows: staged.map((s) => s.part),
			...this.#by,
			by: this.#isLeft ? '' : this.#window,
			...(over ? { over } : {})
		};
		const kept = journal.keep(entry);
		show();
		this.#queue.push(entry);
		if (this.#isLeft) this.#handOn();
		// With no room for this one, the one before is what a page that dies would leave, unless
		// there was none for that either.
		const isBeforeKept = !journal.onPage().some((e) => e.key === waits?.key);
		const takesOver = isGone && (kept || (!!own && !isBeforeKept));
		if (over && takesOver) this.#unqueue(ws, [over]);
		else if (isGone && own) goesOnFrom(later, own);
		// And for what that one went for, which may be in the outbox by now.
		if (own && takesOver && waits?.over) entry.over = waits.over;
		const written = this.#writeQueue();
		if (staged.some(({ op }) => op.fields.deleted_at)) void this.keepComments();
		return kept ? Promise.resolve() : written;
	}

	/**
	 * Records a local edit. It is kept on this device before it shows (in
	 * the journal at once, then in IndexedDB), so a reload or a closed tab
	 * can never lose it, and sent when possible. Edits apply in the order
	 * made, so two quick edits to one row both count, and fields worked
	 * out from other rows see every earlier edit. The promise settles once
	 * the edit shows and is kept; if the journal could not keep it, once writing
	 * it to IndexedDB has been tried, as flush() waits for. An edit that puts back an earlier
	 * text says so with restore, so that the text's history keeps what it was, and
	 * one that deletes a note, or a field on one, only if it is blank says that with
	 * ifBlank. One made while someone types in a field says so with typing: one undo takes
	 * back what was typed without a pause.
	 */
	mutate(
		ws: string,
		entity: Entity,
		id: string,
		fields: Values | ((replica: Replica) => Values),
		opts: EditOptions = {}
	): Promise<void> {
		const group = this.#group || this.#nextGroup++;
		let staged: Staged;
		try {
			const replica = this.replicas.get(ws);
			if (!replica) throw new Error('This notebook has not loaded yet.');
			// Fields that depend on other rows, like a sort key after the last
			// note, are worked out from the replica, which holds every earlier edit.
			let values = typeof fields === 'function' ? fields(replica) : fields;
			// What a note is made by comes after the note.
			if (makeFirst(id, values) && typeof fields === 'function') values = fields(replica);
			const old = replica.get(entity, id);
			staged = replica.prepare(entity, id, values, opts.starts && !old);
			if (replica.gone.size && replica.gone.has(noteOf(staged.op, replica) ?? ''))
				return this.#tooLate(ws, staged.op, replica);
			if (opts.restore) staged.op.restore = true;
			if (opts.ifBlank) staged.op.ifBlank = true;
			if (opts.keepHistory) staged.op.keepHistory = true;
			for (const [k, now] of Object.entries(staged.op.was ?? {})) {
				const from = opts.from?.[k];
				// A field is stored without the spaces around it, mostly.
				const isNow =
					typeof from === 'string' && typeof now === 'string' && from.trim() === now.trim();
				if (from != null && !isNow) staged.op.was![k] = from;
				const own = opts.own?.[k];
				if (own && typeof from === 'string')
					(staged.op.own ??= {})[k] = lettersIn(from, own, isNow ? (now as string) : from);
			}
			// Of a part of a list, as the server counts them already.
			const parts = Object.entries(opts.own ?? {}).filter(([k]) => k.includes('/'));
			if (staged.op.was && parts.length)
				staged.op.own = { ...staged.op.own, ...Object.fromEntries(parts) };
			const together = this.#gathering?.ws === ws ? this.#gathering : null;
			if (opts.undoable !== false && together?.undoable !== false) {
				// A field that came after this device's copy was made is as every row has it at
				// first: a list never set is empty, and no server takes null for it.
				const before = old
					? Object.fromEntries(
							Object.keys(values).map((k) => [k, old.values[k] ?? DEFAULTS[entity][k] ?? null])
						)
					: null;
				const { row, op } = staged;
				const now = Date.now();
				const last = this.#undo.at(-1);
				const typed = opts.typing ? { typed: now } : {};
				const made = { after: row.values, hlc: op.hlc, made: op.made, ...typed };
				if (opts.typing && goesOn(last, { ws, entity, id }, values, now)) Object.assign(last, made);
				else this.#undo.push({ ws, entity, id, before, group, ...made });
				this.#trimUndo();
				this.canUndo = true;
			} else {
				// Not undone itself, but part of the step, as the text of an import is.
				const last = this.#undo.at(-1);
				if (last?.group === group) [last.hlc, last.made] = [staged.op.hlc, staged.op.made];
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
			const show = () => replica.apply(staged.row);
			return this.#save(
				ws,
				[staged],
				show,
				opts.typing ? this.#goesOver(ws, staged, old) : undefined
			);
		} catch (err) {
			return Promise.reject(err);
		}
	}

	/** The last save of a field being typed in. */
	#typing: { field: string; opId: string; hlc: string; made?: Made } | null = null;

	/**
	 * The save that this one takes the place of, while someone types: a field is saved whole
	 * each half second, and only the last of it need be sent. Not once anything else was
	 * done to the field, nor for a list, which says what each edit changed in it.
	 */
	#goesOver(ws: string, { op }: Staged, old: Row | undefined): string | undefined {
		const names = Object.keys(op.fields);
		const isList = names.some((k) => LISTS[op.entity]?.includes(k));
		if (isList || names.some((k) => typeof op.fields[k] !== 'string')) return undefined;
		const field = [ws, op.entity, op.id, ...names].join('/');
		const last = this.#typing;
		const isLast = last?.field === field && names.every((k) => old?.clocks[k] === last.hlc);
		if (isLast) op.made = instead(op.made, last.made);
		this.#typing = { field, opId: op.opId, hlc: op.hlc, made: op.made };
		return isLast ? last.opId : undefined;
	}

	/** Typing in a field that waits to be sent: since when, and what sends it. */
	#typed: { since: number; timer: ReturnType<typeof setTimeout> } | null = null;
	/** It goes now, or not at all. */
	#typedGoes() {
		clearTimeout(this.#typed?.timer);
		this.#typed = null;
	}
	/** Sends what is typed in a field once whoever types it pauses, and now and then if they don't. */
	#sendTyped() {
		const since = this.#typed?.since ?? Date.now();
		clearTimeout(this.#typed?.timer);
		const wait = Math.max(0, Math.min(TYPED_PAUSE, since + TYPED_LATEST - Date.now()));
		this.#typed = { since, timer: setTimeout(() => void this.flush(), wait) };
	}

	/**
	 * Edits on their way into IndexedDB, in the order made. What can't be written stays
	 * here, with all that comes after it, and is tried again: soon, then ever later, and
	 * whenever there is more to write. Meanwhile the server gets them from here (flush).
	 */
	#queue: Writing[] = [];
	/** Whether all of them are written, and where they are if not. */
	#stored: Stored = WRITTEN;

	#queued(ws?: string): Pending[] {
		return this.#queue
			.filter((w) => (ws ?? w.ws) === w.ws)
			.flatMap((w) => w.ops.map((op) => ({ ws: w.ws, op, schema: w.schema, user: w.user })));
	}
	/** Takes edits out of what is to be sent. The rows they are in are still to be written. */
	#unqueue(ws: string, ops: string[]) {
		const done = new Set(ops);
		for (const w of this.#queue) {
			if (w.ws !== ws || !w.ops.some((op) => done.has(op.opId))) continue;
			w.ops = w.ops.filter((op) => !done.has(op.opId));
			// The next start need not send it. The rows come with a pull if they are not written by then.
			if (!w.ops.length) journal.done(w.key);
		}
		if (this.#unwritten) this.#tally();
	}

	/** Counts what is not written, and says so if what someone writes is kept nowhere on this device. */
	#tally() {
		const isOnPage = this.#stored.is === 'on the page';
		this.#unwritten = this.#stored.is === 'written' ? 0 : this.#queued().length;
		const nowhere = new Set(journal.onPage().map((e) => e.key));
		const isUnsaved = isOnPage && this.#queue.some((w) => w.ops.length > 0 && nowhere.has(w.key));
		const since = isUnsaved ? (this.#unsavedSince ?? Date.now()) : null;
		this.#unsavedSince = since;
		// Sending takes a moment, and it is all right until that takes too long.
		const goes =
			this.#online &&
			this.#sent.is === 'taken' &&
			!this.updateRequired &&
			navigator.onLine !== false;
		const isLate = since !== null && (!goes || Date.now() - since > SENT_WITHIN);
		sayNoRoom('edits', !isOnPage ? null : isLate ? 'lost' : 'sent');
	}

	/** Has what waits written after every earlier write. */
	#writeQueue(): Promise<void> {
		this.#hold();
		const written = this.#edits.then(() => this.#write()).finally(() => this.#hold());
		this.#edits = written;
		return written;
	}

	/** Writes all that waits to be, in one go, or else what there is room for. */
	async #write() {
		const those = this.#queue;
		if (!those.length) return;
		const writing = [...those];
		let left: Writing[] = [];
		try {
			await this.#writeOf(writing);
		} catch (err) {
			console.warn('Preston: edits could not be written yet:', err);
			if (this.#queue !== those) return;
			const isAlone = writing.length === 1;
			const put = async (w: Writing) =>
				!isAlone && this.#queue === those && (await this.#writeOf([w]).then(...SAID));
			left = await journal.whereRoom(writing, put);
			if (this.#queue !== those) return;
		}
		const typed = this.#typing?.opId;
		const isTyped = !!typed && writing.every((w) => w.ops.every((op) => op.opId === typed));
		if (left.length) {
			// What was said of it stays said until something is kept again.
			const waited = journal.onPage().length;
			this.#writeLater(notWritten(this.#stored, journal.again(), waited > 0));
			if (left.length < writing.length) void this.#recount();
			this.#tally();
			this.pending = Math.max(this.pending, this.#unwritten);
			this.#scheduleFlush();
			return;
		}
		this.#written();
		this.#tally();
		if (isTyped) this.#sendTyped();
		else this.#scheduleFlush();
	}

	/** Edits on their way into IndexedDB just now, as they were when that began. */
	#beingPut = new Set<string>();
	/**
	 * Takes the edit that one takes the place of out of the outbox, inside a transaction.
	 * Says how many that was. One that says what it is a change to stays if the server may
	 * have it; of any other that is being sent the server hears first, and of this one after.
	 */
	async #goesFor({ over, ops }: Writing, edits: { op: Op }[]): Promise<number> {
		if (!over) return 0;
		const before = await local.outbox.filter((p) => p.op.opId === over).first();
		const later = edits.find((e) => e.op.opId === ops[0]?.opId)?.op;
		if (!before || !later) return 0;
		const isSent = before.sent || this.#going.has(over);
		if (later.was && (isSent || !goesFor(later, before.op))) return 0;
		await local.outbox.delete(before.n!);
		if (later.was) goesOnFrom(later, before.op);
		return 1;
	}

	/** Writes some of what waits to be, and takes it out of that. */
	async #writeOf(writing: Writing[]) {
		const those = this.#queue;
		const parts = writing.flatMap((w) => {
			const replica = this.replicas.get(w.ws);
			return w.rows.flatMap((part) => {
				// An edit may have been taken back since, or its row have gone.
				const now = replica?.get(part.entity, part.id);
				if (replica && !now) return [];
				return [{ ...$state.snapshot(now ? stillIn(now, part) : part), ws: w.ws } as WsPart];
			});
		});
		const edits = writing.flatMap((w) =>
			w.ops.map((op) => ({
				ws: w.ws,
				op: $state.snapshot(op) as Op,
				schema: w.schema,
				user: w.user
			}))
		);
		let gone = 0;
		for (const { op } of edits) this.#beingPut.add(op.opId);
		try {
			await local.transaction('rw', local.rows, local.outbox, async () => {
				gone = 0;
				// The edits say whose they are, and the rows would show them to whoever is here now.
				if (!isAnothers(this.user)) await this.#putParts(parts);
				for (const w of writing) gone += await this.#goesFor(w, edits);
				await local.outbox.bulkAdd(edits);
			});
		} finally {
			for (const { op } of edits) this.#beingPut.delete(op.opId);
		}
		for (const w of writing) journal.done(w.key);
		if (this.#queue !== those) return;
		for (const w of writing) those.splice(those.indexOf(w), 1);
		// Those that waited for this write are counted already.
		if (!this.#unwritten) this.pending += edits.length;
		this.pending = Math.max(0, this.pending - gone);
	}

	/**
	 * Puts what edits changed into the rows as they are stored, inside a transaction. This
	 * window may not have heard of what else is new in them, which another one has written.
	 * A row that is not there was taken out by another window, or is still to be written
	 * whole (#owed), unless the edit made it.
	 */
	async #putParts(parts: WsPart[]) {
		const keyOf = (p: WsPart) => [p.ws, p.entity, p.id] as [string, Entity, string];
		const keys = new Map(parts.map((p) => [keyOf(p).join('/'), keyOf(p)]));
		const stored = await local.rows.bulkGet([...keys.values()]);
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local to this write
		const rows = new Map([...keys.keys()].map((key, i) => [key, stored[i]]));
		for (const { ws, made, ...part } of parts) {
			const key = keyOf({ ws, ...part }).join('/');
			const row = rows.get(key);
			if (row || made) rows.set(key, { ...journal.merge(row, part), ws });
		}
		await local.rows.bulkPut([...rows.values()].filter((row) => row !== undefined));
	}

	/** Tries again in a while to write what could not be. */
	#writeLater(now = notWritten(this.#stored, true, false)) {
		// Signed out: nothing is tried again, and what the journal has waits for the next start.
		if (!this.#running) return void (this.#stored = now.is === 'on the page' ? now : WRITTEN);
		this.#stored = now;
		if (now.is === 'written' || now.timer !== undefined) return;
		now.timer = setTimeout(
			() => {
				if (this.#stored.is !== 'written') this.#stored.timer = undefined;
				void this.#writeQueue().then(() => this.flush());
			},
			Math.min(WRITE_LATEST, WRITE_AGAIN * 2 ** now.tries++)
		);
	}
	#written() {
		if (this.#stored.is !== 'written') clearTimeout(this.#stored.timer);
		this.#stored = WRITTEN;
	}

	/**
	 * Saves many new rows at once, in one transaction on this device, in
	 * the order given (a subnotebook before its notes): what an import makes. They are not undone one by one; the caller undoes them as a
	 * whole (deleting the subnotebook made).
	 */
	insert(ws: string, rows: { entity: Entity; id: string; values: Values }[]): Promise<void> {
		try {
			const replica = this.replicas.get(ws);
			if (!replica) throw new Error('This notebook has not loaded yet.');
			const prepared = rows.map((r) => replica.prepare(r.entity, r.id, r.values));
			const show = () => {
				for (const { row } of prepared) replica.apply(row);
			};
			if (!this.#samples.has(ws) && this.#gathering?.ws !== ws)
				return this.#save(ws, prepared, show);
			show();
			if (!this.#samples.has(ws)) this.#gathering!.staged.push(...prepared);
			return Promise.resolve();
		} catch (err) {
			return Promise.reject(err);
		}
	}

	/**
	 * Puts edits the journal kept, and IndexedDB never got (the page went
	 * before it could), into IndexedDB: before the replicas load from it.
	 */
	async #recover() {
		// What only this page has: the engine was stopped, and starts again.
		// None of anyone else's, which wait there for them if Recovered text had no room.
		const entries = [...journal.unfinished(), ...journal.onPage()].filter((e) =>
			this.#isMine(e.user)
		);
		if (!entries.length) return;
		// Tried once here, as any other edits: if it fails they show all the same (#load), and
		// go on waiting.
		this.#queue.push(...entries);
		await this.#writeQueue();
	}

	/** This window, as the journal and the others name it. */
	#window = uuid();
	/** The page has gone, or is put away: what it still keeps is anyone's to send. */
	#isLeft = false;
	#pageLeft = () => {
		this.#isLeft = true;
		if (this.#queue.length || this.pending) this.#handOn();
	};
	#handOn() {
		journal.hand(this.#window, '');
		journal.sayLeft();
	}
	/** It came back, as it was. */
	#back = () => {
		this.#isLeft = false;
		journal.hand('', this.#window, new Set(this.#queue.map((w) => w.key)));
		// What others left meanwhile, it was not told of, or let be.
		this.#takeOver(this.#journalOf(''));
	};

	/** Lets go of the lock that says this window is there, and has something in its hands. */
	#letGoOf: (() => void) | undefined;
	/**
	 * Holds a lock for as long as something waits here to be written: a window that crashes
	 * loses it, and one that is only slow, or frozen, does not.
	 */
	#hold() {
		if (!navigator.locks || !this.#queue.length === !this.#letGoOf) return;
		this.#letGoOf?.();
		this.#letGoOf = undefined;
		if (!this.#queue.length) return;
		const held = new Promise<void>((done) => (this.#letGoOf = done));
		navigator.locks.request(journal.lockOf(this.#window), () => held).catch(() => {});
	}

	#leftElsewhere: (() => void) | undefined;
	/** Takes over what other windows leave as they close (left.ts), and leaves what this one does. */
	#watchLeft() {
		this.#leftElsewhere?.();
		window.addEventListener('pagehide', this.#pageLeft);
		window.addEventListener('pageshow', this.#back);
		const over = new AbortController();
		let stop = () => {};
		insist(() => import('./left'), undefined, over.signal)
			.then(({ watchLeft }) => {
				if (over.signal.aborted) return;
				stop = watchLeft({
					goes: this.#goes,
					journalOf: (by) => this.#journalOf(by),
					take: (entries) => this.#takeOver(entries),
					send: () => this.#sendLeft()
				});
			})
			.catch((err) => console.warn('Preston: other windows are not followed:', err));
		this.#leftElsewhere = () => {
			over.abort();
			stop();
			window.removeEventListener('pagehide', this.#pageLeft);
			window.removeEventListener('pageshow', this.#back);
		};
	}
	/** This person's edits that another window has in the journal: one window's, or all. */
	#journalOf(by?: string) {
		// One that the start found and could not write yet is here already.
		const has = (e: journal.Entry) =>
			e.by === this.#window || this.#queue.some((w) => w.key === e.key);
		const isTheirs = (e: journal.Entry) => !has(e) && e.by === (by ?? e.by);
		return journal.unfinished().filter((e) => isTheirs(e) && this.#isMine(e.user));
	}
	/** Makes edits of a window that has gone this one's own, and shows them here. */
	#takeOver(entries: journal.Entry[]) {
		// One that is going too would take them along: they are for a window that stays.
		if (!this.#running || this.#isLeft || !entries.length) return;
		journal.hand('', this.#window, new Set(entries.map((e) => e.key)));
		for (const e of entries) this.#showQueued(e, this.replicas.get(e.ws));
		this.#queue.push(...entries);
		void this.#writeQueue();
	}
	/** Shows what an edit in the queue changed, in a copy that has not heard of it. */
	#showQueued(w: Writing, replica: Replica | undefined) {
		for (const part of replica ? w.rows : []) {
			const old = replica!.get(part.entity, part.id);
			if (old || part.made) replica!.apply(journal.merge(old, part));
		}
	}
	/** Sends what waits in the outbox. When nothing can go, the next try has it with the rest. */
	async #sendLeft() {
		if (!this.#online || this.#sent.is === 'refused') return;
		if (await local.outbox.filter(this.#goes).first()) await this.flush();
	}

	#scheduleFlush() {
		this.#flushTimer ??= setTimeout(() => {
			this.#flushTimer = undefined;
			void this.flush();
		}, 50);
	}

	/** The edits not yet sent, once those on their way into IndexedDB are in. */
	async unsent(): Promise<Pending[]> {
		await this.#edits;
		const queued = this.#queued();
		return once([...(await local.outbox.orderBy('n').toArray()), ...queued]);
	}

	/**
	 * Saves the last words here, before this device's copy goes: they are in the outbox,
	 * or the journal, with whatever was typed while the rest was put there. Nothing
	 * more is, if nothing is open to type in.
	 */
	async lastWords(): Promise<void> {
		for (let round = 1; round <= 20; round++) {
			saveTyping(true);
			const saved = this.#edits;
			await saved;
			saveTyping(true);
			if (saved === this.#edits) return;
		}
	}

	/** Whether an edit is this person's to send, and not one left by whoever was here before. */
	#isMine = (user?: string) => !user || !this.user || user === this.user;
	/** Whether an edit is to be sent from here. */
	#goes = (p: Pending) => this.#isMine(p.user) && !this.#apart.has(p.ws) && !this.#isDone(p);

	/** For which time without a sure clock the server was asked what time it is, and answered. */
	#asked = '';

	/** Sends unsent edits, oldest first. One tab at a time does this. */
	async flush() {
		this.#typedGoes();
		if (!this.#running || this.updateRequired) return;
		// This is the one that was to come.
		clearTimeout(this.#flushTimer);
		this.#flushTimer = undefined;
		// Edits on their way into IndexedDB go too.
		await this.#edits;
		const run = async () => {
			// Another window may have sent what was made here just before.
			noteSent();
			// What a write that failed left out.
			for (const [ws, owed] of [...this.#owed]) if (!owed.whole) await this.#storeOrLater(ws);
			// The window that sent them until now may have closed before it told of these.
			for (const ws of this.replicas.keys()) if (await this.#undoRefused(ws)) void this.pull(ws);
			let most = PUSH_BATCH;
			let early = false;
			let isHeard = false;
			// Notebooks whose edits are not taken now: the others' still go.
			// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local to this run
			const stuck = new Map<string, unknown>();
			// Notebooks whose copy was made again on the way.
			// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local to this run
			const again = new Set<string>();
			for (;;) {
				const goes = (p: Pending) => !stuck.has(p.ws) && this.#goes(p);
				const next = local.outbox.orderBy('n').filter(goes);
				let batch = onePush(await next.limit(most).toArray());
				// What this device can't write goes from here, after all that was made before it.
				if (!batch.length && this.#unwritten)
					batch = onePush(this.#queued().filter(goes).slice(0, most));
				if (batch.length === 0) break;
				// With no connection the last time, it is looked for first: an edit that may have
				// been sent stays as it is, and typing offline would leave one with every try.
				if (!this.#online && !isHeard) {
					await this.#reach();
					isHeard = true;
				}
				batch = await this.#goingOut(batch);
				if (batch.length === 0) continue;
				const ws = batch[0].ws;
				// A wrong clock is set right before anything goes out with it.
				const { unsure } = this.#clock;
				if (unsure && unsure !== this.#asked) {
					// With no connection it is asked again, before the first that goes.
					if ((await this.epochNow()) !== null) this.#asked = unsure;
				}
				try {
					await this.#push(ws, batch);
					most = Math.min(PUSH_BATCH, most * 2);
				} catch (err) {
					// The copy these were made on is no longer how things are: the server was
					// restored from a backup, or what they may see changed. That comes first, as
					// what they build on may be gone (#bootstrap).
					if (err instanceof ApiError && err.status === 410 && !again.has(ws)) {
						again.add(ws);
						await this.pull(ws);
					}
					// It has said what time it is with that.
					else if (err instanceof ApiError && err.code === 'clock_ahead' && !early) early = true;
					// Refused whole for one of them: sent in smaller lots until that one is
					// alone, so it can't hold up the rest for good.
					else if (unreadable(err) && batch.length > 1) most = batch.length >> 1;
					else if (unreadable(err) && (await this.#takesAny(ws)))
						await this.#refusedAlone(ws, batch[0], (err as ApiError).message);
					else if (oneNotebook(err)) stuck.set(ws, err);
					else throw err;
				}
			}
			for (const err of stuck.values()) throw err;
		};
		this.#busy++;
		try {
			await this.#inLine('preston-flush', run);
			this.#online = true;
			const was = this.#sent;
			this.#sent = TAKEN;
			if (was.is === 'refused' && was.told !== undefined) toasts.dismiss(was.told);
		} catch (err) {
			this.#notSent(err);
		} finally {
			this.#busy--;
			this.#tally();
			await this.#recount();
		}
	}

	/** Asks the server something small, to hear whether it is there. Throws if it is not. */
	async #reach() {
		await call(api.GET('/auth/state')).catch((err) => {
			if (err instanceof ApiError && err.code === 'network') throw err;
		});
	}

	/**
	 * Settles once the server has answered every edit made here, and what came of them is here.
	 * It never does once the person has signed out.
	 */
	async settled(): Promise<void> {
		const isAll = () =>
			this.#running &&
			this.#online &&
			this.#sent.is === 'taken' &&
			!this.#queue.length &&
			!this.pending;
		for (; ; await new Promise((ok) => setTimeout(ok, LOOKS_AGAIN))) {
			if (!this.#running) return new Promise(() => {});
			if (!isAll()) continue;
			await Promise.all([...this.replicas.keys()].map((ws) => this.pull(ws)));
			if (isAll()) return;
		}
	}

	/** Whether the server takes edits for a notebook at all, asked with none. */
	async #takesAny(ws: string): Promise<boolean> {
		try {
			await this.#send(ws, []);
			return true;
		} catch (err) {
			if (oneNotebook(err)) return false;
			throw err;
		}
	}

	/** Takes back an edit the server could not read, as one it refused, and keeps what it said. */
	async #refusedAlone(ws: string, edit: Pending, message: string) {
		const op = upgrade(edit)!;
		const result: OpResult = { opId: op.opId, status: 'rejected', message };
		await this.#alone(() => {
			// It did not say what the row holds there.
			return this.#answered(ws, [edit], [op], [result], this.#afresh(ws));
		});
		await this.pull(ws);
	}

	/** With what the edits were made on, so that a server that is older by now takes none of them. */
	#send(ws: string, ops: Op[]) {
		const epoch = this.#epoch.get(ws);
		return call(
			api.POST('/notebooks/{notebookId}/sync/push', {
				params: { path: { notebookId: ws } },
				body: {
					schema: SYNC_SCHEMA,
					...(this.user ? { user: this.user } : {}),
					...(epoch ? { epoch, seq: this.#seq.get(ws) ?? 0 } : {}),
					ops
				}
			})
		);
	}

	/** Edits that say what they are a change to and that the server may have. */
	#going = new Set<string>();
	/**
	 * Notes that these are sent, for those that a later one could take the place of: what is
	 * typed next in a field is then a change to them. Gives those that are still to be.
	 */
	async #goingOut(batch: Pending[]): Promise<Pending[]> {
		const those = batch.filter((p) => p.op.was && !p.sent);
		if (!those.length) return batch;
		for (const p of those) this.#going.add(p.op.opId);
		const gone: Pending[] = [];
		const { outbox } = local;
		await local
			.transaction('rw', outbox, async () => {
				for (const p of those) {
					if (p.n === undefined) continue;
					if (!(await outbox.update(p.n, { sent: true })) && !(await outbox.get(p.n))) gone.push(p);
				}
			})
			// With no room for that, this window knows it still.
			.catch((err) => console.warn('Preston: not noted that edits are sent:', err));
		return batch.filter((p) => !gone.includes(p));
	}

	async #push(ws: string, batch: Pending[]) {
		// Edits made by an older app are sent in this one's shape; one made
		// by a newer app (in another tab) means this one is out of date.
		const ops = batch.map((p) => upgrade(p));
		if (ops.includes(null)) {
			throw new ApiError('update_required', 'A newer version of Preston made these edits.', 426);
		}
		const made = ops as Op[];
		const sent = made.map((op) => this.#clock.asSent(op));
		noteSent();
		const { results } = await this.#send(ws, sent);
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local to this push
		const redated = new Map<string, string>();
		// Whether one was sent with another clock, and may have been too late for that.
		let isBehind = false;
		for (const [i, op] of sent.entries()) {
			// Where the server says the clock, it took all of it.
			const { hlc } = results[i] as OpResult;
			if ((hlc ?? op.hlc) === made[i].hlc) continue;
			redated.set(op.opId, hlc ?? op.hlc);
			if (!hlc) isBehind = true;
		}
		await this.#alone(() => {
			const again = isBehind ? this.#afresh(ws) : undefined;
			return this.#answered(ws, batch, made, results, again, redated);
		});
		for (const op of made) this.#going.delete(op.opId);
		if (isBehind) await this.pull(ws);
	}

	/** Has the copy made again, with the next pull or at the next start: what to put down of it. */
	#afresh(ws: string): Meta {
		this.#epoch.delete(ws);
		return { ws, seq: this.#seq.get(ws) ?? 0, was: this.replicas.get(ws)?.epoch };
	}

	/**
	 * One at a time, in every tab: taking in the answer to a push, and
	 * replacing the copy (#bootstrap). In between each other, a refused edit
	 * read from the outbox could be put back just after it was taken back,
	 * and stay on this device for good.
	 */
	#alone(run: () => Promise<void>): Promise<void> {
		return this.#inLine('preston-settle', run);
	}

	/**
	 * One after another in every window, or in this one alone where the browser has no locks
	 * (plain HTTP). There two windows may send the same edit, which the server takes once.
	 */
	#inLine(name: string, run: () => Promise<void>): Promise<void> {
		if (navigator.locks) return navigator.locks.request(name, run);
		const next = (this.#lines[name] ?? Promise.resolve()).then(run, run);
		this.#lines[name] = next;
		return next;
	}
	#lines: Record<string, Promise<void>> = {};

	/**
	 * Takes in what a push was answered with: here first, and then in IndexedDB. If that
	 * write fails, all of it is written later (#owed), and none of these edits is sent
	 * again meanwhile. `again` is what is put down of a copy that has to be made again.
	 */
	async #answered(
		ws: string,
		batch: Pending[],
		sent: Op[],
		results: OpResult[],
		again?: Meta,
		redated: ReadonlyMap<string, string> = new Map()
	) {
		const replica = this.replicas.get(ws);
		const refused: Refused[] = [];
		const back: TakenBack[] = [];
		// Those that are not there for this person: deleted for good, or out of their sight.
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local to this push
		const lacking = new Set<Op>();
		const isUsedUp = (i: number) =>
			results[i]?.status === 'rejected' && results[i].code === USED_UP;
		// Days that can't be made under their ID: what was written there goes on under the next.
		const usedUp = sent.filter((_, i) => isUsedUp(i));
		for (const { id, fields } of usedUp)
			if (typeof fields.day === 'string') setRefused(id, fields.day);
			else setUsedUp(id);
		const isMissing = (i: number) =>
			results[i]?.status === 'rejected' && results[i].code === 'not_allowed' && !results[i].row;
		// And those that another window heard that of, with something more written in them here.
		const late = sent.flatMap((op, i) => (isMissing(i) && replica && noteOf(op, replica)) || []);
		const days = replica && (await this.#daysOn(ws, usedUp, late, replica));
		const isAlong = (op: Op) => !!days?.isAlong(op);
		for (const [i, op] of sent.entries()) {
			const result = results[i] as OpResult;
			const isTaken = result.status !== 'rejected';
			const as = redated.get(op.opId);
			// What of it did not fit. The next pull brings the rest as it is.
			if (isTaken && result.message) toasts.show(result.message);
			if (isTaken && !as) continue;
			const isLacking = isUsedUp(i) || isMissing(i);
			if (isLacking) lacking.add(op);
			back.push({
				...asRefused(ws, op, replica),
				...(isTaken ? { redated: as } : {}),
				server: result.row && {
					...result.row,
					fields: only(result.row.fields, op),
					clocks: only(result.row.clocks, op)
				},
				lacking: isLacking,
				unsaid: !!again
			});
			if (isTaken) continue;
			// What it held is saved in another row, which the next pull brings.
			if (result.code === 'placed_elsewhere' || isAlong(op)) continue;
			refused.push({ op, why: result.message ?? '' });
			console.warn('Preston: an edit was refused:', result.message);
		}
		// What was written in them is kept before anything is taken back. If it
		// can't be, this throws, and the edits stay in the outbox.
		const kept = refused.length ? await keep(this.user ?? '', ws, refused, replica) : 0;
		// A note that is not there goes whole, as when a pull says so (#take).
		const away = [
			...new Set([
				...[...lacking].flatMap((op) => (op.entity === 'note' ? [op.id] : [])),
				...late.filter(refusedDay)
			])
		];
		const rest = replica
			? await this.#keepFrom(ws, new Set(away), replica, isAlong)
			: { edits: [], back: [], words: 0, along: [] };
		// All of this in one turn: nothing is typed between what was kept and what goes.
		days?.goOn([...sent.filter(isAlong), ...rest.along]);
		const left = replica ? away.flatMap((id) => this.#letGo(ws, id, replica)) : [];
		const owed = this.#owedOf(ws);
		// Another window may have written on them what this one never had.
		for (const id of away) if (!owed.notes.has(id)) owed.notes.set(id, []);
		if (replica) this.#undoHere(replica, back, true);
		this.#owe(ws, [...lacking]);
		for (const t of back) owed.back.add(t);
		for (const [i, op] of sent.entries())
			if (results[i]?.status !== 'rejected' && !redated.has(op.opId)) owed.taken.add(op.opId);
		this.#finish(
			ws,
			batch.map((p) => p.op.opId)
		);
		this.#putAway(ws, this.#seq.get(ws) ?? 0, rest);
		this.#daysGone(left);
		const said = days?.says(left);
		if (said && rest.words) this.#say(said, rest.words);
		else if (said) toasts.show(said);
		const others = left.filter((r) => !days?.isOf(r));
		this.#closed(ws, others, said ? 0 : rest.words, kept > 0);
		// The edit showed at once and has just been taken back: say so.
		// Of a note that has gone meanwhile it has been said, and its words are kept.
		const isSaid =
			!kept && replica && refused.every((r) => replica.gone.has(noteOf(r.op, replica) ?? ''));
		if (refused.length && !isSaid) {
			const what = refused.length === 1 ? 'A change' : `${refused.length} changes`;
			this.#say(`${what} could not be saved. ${refused[0].why || NO_REASON}`, kept);
		}
		await this.#storeOrLater(ws, again);
		// Those are undone here already.
		if (back.length) await this.#undoRefused(ws);
	}

	/**
	 * How days whose ID is used up go on: those that some edits would have made, and those of
	 * some notes that another window was refused.
	 */
	async #daysOn(ws: string, usedUp: Op[], notes: string[], replica: Replica) {
		const late = [...new Set(notes)].flatMap((id) => {
			const day = refusedDay(id);
			if (!day || usedUp.some((op) => op.id === id)) return [];
			return [{ opId: '', hlc: '', entity: 'note' as const, id, fields: { day } }];
		});
		if (!usedUp.length && !late.length) return undefined;
		const { goingOn } = await insist(() => import('../daily/again'));
		return goingOn(ws, this.user ?? '', [...usedUp, ...late], replica);
	}

	/** This person's days that went for good, or where they can't see them, are not made again under their ID. */
	#daysGone(left: Row[]) {
		for (const { entity, id, values } of left)
			if (entity === 'note' && values.day && values.created_by === this.user) setUsedUp(id);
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
	 * Keeps what was written in a notebook this person is no longer in and was
	 * never sent: it goes from the device with the notebook.
	 */
	async keepUnsent(ws: string, edits: Pending[], replica?: Replica) {
		const refused = edits.map((p) => ({
			op: upgrade(p) ?? p.op,
			why: 'You are no longer in this notebook.'
		}));
		const kept = await keep(this.user ?? '', ws, refused, replica);
		if (kept) this.#say('Some changes were not sent before you left a notebook.', kept);
	}

	// One pull or first copy of a notebook at a time: an older answer taken in
	// after a newer one could put back a note that has gone.
	#turns = new Map<string, Rounds>();

	#inTurn(ws: string, first: () => Promise<void>): Promise<void> {
		const turn = new Rounds();
		this.#turns.set(ws, turn);
		return turn.run(first, () => this.#pullOnce(ws));
	}

	/** Pulls everything after this device's last change number. */
	pull(ws: string): Promise<void> {
		const pull = () => this.#pullOnce(ws);
		return this.#turns.get(ws)?.run(pull) ?? this.#inTurn(ws, pull);
	}

	/**
	 * Whether what the server answers comes too late to be kept here: the notebook was let go
	 * of, or loaded anew, or the browser is someone else's by now.
	 */
	#isOver = (ws: string, replica: Replica) =>
		this.replicas.get(ws) !== replica || isAnothers(this.user);

	async #pullOnce(ws: string) {
		const replica = this.replicas.get(ws);
		if (!replica || !this.#running || this.updateRequired || this.#samples.has(ws)) return;
		this.#busy++;
		try {
			await this.#undoRefused(ws);
			for (;;) {
				const after = this.#seq.get(ws) ?? 0;
				// The epoch changes when the server is restored from a backup;
				// a copy from before then starts again.
				const epoch = this.#epoch.get(ws);
				const note = await call(
					api.GET('/notebooks/{notebookId}/sync/changes', {
						params: { path: { notebookId: ws }, query: { after, epoch, schema: SYNC_SCHEMA } }
					})
				);
				if (this.#isOver(ws, replica)) return;
				const away = note.changes.filter((c) => c.gone && c.entity === 'note').map((c) => c.id);
				let had: Meta | undefined;
				const take = async () => void (had = await this.#take(ws, replica, note, epoch, away));
				await (away.length ? this.#alone(take) : take());
				if (this.#isOver(ws, replica)) return;
				// Another window deleted the copy: it is made again, whole.
				if (!had) return await this.#bootstrap(ws);
				// Or put an older one in its place: what came after that is asked for once more.
				const isOlder = !!epoch && had.epoch === epoch && had.seq < after;
				this.#seq.set(ws, isOlder ? had.seq : note.seq);
				if (!isOlder && !note.more) break;
			}
			this.#online = true;
			this.#pulled(ws);
		} catch (err) {
			this.#behind.add(ws);
			if (err instanceof ApiError && err.status === 410) {
				await this.#bootstrap(ws).catch((e) => this.#notPulled(e));
			} else {
				this.#notPulled(err);
			}
		} finally {
			this.#busy--;
		}
	}

	/**
	 * Takes in one answer to a pull, in the order it has, and how far it goes with it.
	 * Returns how far the stored copy had come, as #store does.
	 */
	async #take(
		ws: string,
		replica: Replica,
		note: { seq: number; changes: SyncChange[] },
		epoch: string | undefined,
		away: string[]
	): Promise<Meta | undefined> {
		const kept = await this.#keepFrom(ws, new Set(away), replica);
		// All of this in one turn: nothing is typed between what was kept and what goes.
		const left: Row[] = [];
		for (const c of note.changes) {
			if (c.gone) {
				if (c.entity === 'note') left.push(...this.#letGo(ws, c.id, replica));
				continue;
			}
			replica.remote(c.entity, c.id, c.fields, c.clocks);
			const row = replica.get(c.entity, c.id);
			if (!row) continue;
			// Also one that this window has as the server says it: another may have put a copy
			// that lacks it in the place of what is stored (#bootstrap).
			this.#owe(ws, [row]);
			// A document's rows the server merged into one are no use kept.
			if (c.entity === 'note_update' && row.values.deleted_at != null)
				replica.forget(c.entity, c.id);
		}
		this.#putAway(ws, note.seq - 1, kept);
		this.#daysGone(left);
		this.#closed(ws, left, kept.words);
		void this.keepComments();
		const subnotebooks = $state.snapshot(this.#subnotebooks.get(ws));
		const had = await this.#store(ws, { ws, seq: note.seq, epoch, subnotebooks });
		if (away.length) await this.#recount();
		return had;
	}

	/**
	 * Keeps what was written on notes that are going and was never sent, with
	 * what was typed there a moment ago: it goes to Recovered text. Says which
	 * edits those are, to be taken out of the outbox, and how many things had
	 * words, and which are not kept because they go along to another note. The caller lets
	 * the notes go in the same turn as this resolves.
	 */
	async #keepFrom(
		ws: string,
		notes: ReadonlySet<string>,
		replica: Replica,
		isAlong: (op: Op) => boolean = () => false
	): Promise<{ edits: string[]; back: TakenBack[]; words: number; along: Op[] }> {
		if (!notes.size) return { edits: [], back: [], words: 0, along: [] };
		let words = 0;
		for (let round = 1; ; round++) {
			// Open editors, and fields being written in.
			saveTyping(true);
			const saved = this.#edits;
			await saved;
			const edits = (await this.#waitingIn(ws)).filter(
				(p) => notes.has(noteOf(p.op, replica) ?? '') && !this.#isDone(p)
			);
			const ops = edits.map((p) => upgrade(p) ?? p.op);
			const lost = ops.filter((op) => !isAlong(op));
			words += await keep(
				this.user ?? '',
				ws,
				lost.map((op) => ({ op, why: MOVED_AWAY })),
				replica
			);
			saveTyping(true);
			// Nothing was written while that went on, or it goes round again; what is
			// kept already is passed over. Not for ever: the server refuses what is
			// written after the last round, and it is kept then.
			if (saved === this.#edits || round === 20) {
				const back = edits.map(({ op }) => asRefused(ws, op, replica));
				const along = ops.filter(isAlong);
				return { edits: edits.map((p) => p.op.opId), back, words, along };
			}
		}
	}

	/** Takes a note away, with all on it and what undo knew of it. */
	#letGo(ws: string, noteId: string, replica: Replica): Row[] {
		const rows = replica.takeAway(noteId);
		if (!rows.length) return rows;
		const files = rows.filter((r) => r.entity === 'note_attachment').map((r) => r.id);
		this.#owedOf(ws).notes.set(noteId, files);
		this.#forgetSteps((s) => s.ws === ws && isAbout(s, noteId));
		// An editor still open on it sends nothing more.
		resetDoc(docKey(noteId));
		return rows;
	}

	/** Says that notes have gone: whoever shows one closes it. */
	#closed(ws: string, left: Row[], words: number, said = words > 0) {
		const notes = left
			.filter((r) => r.entity === 'note')
			.map((r) => ({
				id: r.id,
				subnotebookId: typeof r.values.subnotebook_id === 'string' ? r.values.subnotebook_id : null,
				name: shownName({
					title: String(r.values.title ?? ''),
					body: String(r.values.body ?? ''),
					day: typeof r.values.day === 'string' ? r.values.day : null
				})
			}));
		if (!notes.length) return;
		const isOn = (d: CommentDraft) => d.ws === ws && notes.some((n) => n.id === d.note);
		// Where a comment being written there went is said too, once it is kept.
		const isWritten = draftsOf(this.user ?? '').some(isOn);
		this.onNotesGone(ws, notes, said || words > 0 || isWritten);
		if (words) this.#say(MOVED_AWAY, words);
	}

	#comments: Promise<void> = Promise.resolve();
	#commentsTimer: ReturnType<typeof setTimeout> | undefined;

	/** Comments being written on what is gone can't be posted: they go to Recovered text. */
	keepComments(): Promise<void> {
		return (this.#comments = this.#comments.then(async () => {
			const user = this.user;
			if (!user || !this.#running || !draftsOf(user).length) return;
			// Their boxes close first, and keep what was typed in them last.
			await tick();
			saveTyping(true);
			try {
				const { keepUnpostable } = await import('../recovered/others');
				const lost = await keepUnpostable(user);
				if (!lost.length) return;
				const isAway = lost.every((d) => this.replicas.get(d.ws)?.gone.has(d.note));
				this.#say(isAway ? MOVED_AWAY : NO_PLACE, lost.length);
			} catch (err) {
				// They stay where they are kept as they are written.
				console.warn('Preston: a comment on what is gone waits:', err);
				clearTimeout(this.#commentsTimer);
				this.#commentsTimer = setTimeout(() => void this.keepComments(), 30_000);
			}
		}));
	}

	/** Forgets the rest of what this device holds of notes that have gone. */
	async #forgetNotes(ws: string, notes: ReadonlyMap<string, string[]>) {
		const replica = this.replicas.get(ws);
		const gone = new Map([...notes].filter(([id]) => !replica?.get('note', id)));
		try {
			const keys = [...gone.keys()].map((id) => [ws, id] as [string, string]);
			await local.written.bulkDelete(keys);
			await local.histories.bulkDelete(keys);
			await forgetNoteFiles(ws, [...gone.values()].flat());
			// Pictures that waited for them. Cut short, those are found the next time any is sent.
			const those = new Set(gone.keys());
			if ((await picturesHere(ws, this.user ?? '')).some((p) => those.has(p.note)))
				await (await import('./pictures')).leaveNotes(ws, those);
		} catch (err) {
			console.warn('Preston: something of a note that has gone stays on this device:', err);
		}
	}

	/** Forgets files that were in sight and are not in the server's whole copy. */
	async #forgetHidden(ws: string) {
		try {
			const waiting = new Set((await picturesHere(ws)).map((p) => p.id));
			const rows = this.replicas.get(ws);
			if (!rows) return;
			await local.histories
				.where('ws')
				.equals(ws)
				.filter((h) => !rows.get('note', h.note))
				.delete();
			await forgetFilesBut(
				ws,
				(id) =>
					waiting.has(id) || !!(rows.get('note_attachment', id) ?? rows.get('file_version', id))
			);
		} catch (err) {
			console.warn('Preston: files that are out of sight stay on this device:', err);
		}
	}

	/** An edit made to a note that has just gone, as by a field left when it closed. */
	async #tooLate(ws: string, op: Op, replica: Replica): Promise<void> {
		// Or to a day that goes on in another.
		const days = await this.#daysOn(ws, [], [noteOf(op, replica) ?? ''], replica);
		if (days?.isAlong(op)) return days.goOn([op]);
		const kept = await keep(this.user ?? '', ws, [{ op, why: MOVED_AWAY }], replica);
		if (kept) this.#say(MOVED_AWAY, kept);
	}

	/**
	 * Called when notes were moved where this person can't see them, or deleted
	 * for good, and have left this device. `said` when a message has gone out
	 * already, about words of theirs that were kept.
	 */
	onNotesGone: (
		ws: string,
		notes: { id: string; subnotebookId: string | null; name: string }[],
		said: boolean
	) => void = () => {};

	/**
	 * Replaces the replica with the server's copy, then replays this
	 * device's unsent edits on top so none are lost. Notes this device had and
	 * the copy lacks go as they do when a pull says so. When the server was restored
	 * from a backup, what only this device still has is kept first.
	 */
	async #bootstrap(ws: string) {
		const replica = this.replicas.get(ws);
		if (!replica) return;
		this.#busy++;
		this.#behind.add(ws);
		let worked = () => {};
		try {
			// The notes the server has given this device, or taken from it. One made here
			// and sent while the copy is read may not be in the copy, and has not gone.
			// Those here are listed before what was not sent is read: one begun during that
			// read would be missed there, and taken for one the server had.
			let edits: Promise<unknown>;
			do {
				edits = this.#edits;
				await edits;
			} while (edits !== this.#edits);
			const here = [...replica.rows.values()].filter((r) => r.entity === 'note').map((r) => r.id);
			const waited = await this.#waitingIn(ws);
			const made = new Set(
				waited
					.filter(({ op }) => op.entity === 'note' && 'created_by' in op.fields)
					.map(({ op }) => op.id)
			);
			const held = here.filter((id) => !made.has(id));
			const hadThen = this.#seq.get(ws) ?? 0;
			const snap = await call(
				api.GET('/notebooks/{notebookId}/sync/bootstrap', {
					params: { path: { notebookId: ws }, query: { schema: SYNC_SCHEMA } }
				})
			);
			// It was let go of, and may be loaded anew by now.
			if (this.#isOver(ws, replica)) return;
			const rows = snap.rows.map((r) => ({
				entity: r.entity,
				id: r.id,
				values: r.fields,
				clocks: r.clocks
			}));
			const was = replica.epoch;
			const seq = this.#seq.get(ws) ?? 0;
			// A lower number, when the database was put back by hand: the epoch is as it was.
			// Lower than when it was asked for: signed in again, a newer copy may have come while
			// this one was on its way. What came with that is asked for once more.
			const isLower = snap.seq < Math.min(seq, hadThen);
			const restored = !!was && (was !== snap.epoch || isLower);
			const isBehind = !restored && snap.seq < seq;
			const m = restored ? await import('../recovered/restored') : null;
			if (m) worked = m.sayWorking();
			await this.#alone(async () => {
				// Once the rows are replaced nothing tells which texts had refused words.
				await this.#undoRefused(ws);
				const there = new Set(snap.rows.filter((r) => r.entity === 'note').map((r) => r.id));
				const away = held.filter((id) => !there.has(id));
				let found: Restored | undefined;
				if (m) {
					const { user, device } = this;
					const before = { user: user ?? '', ws, replica, rows, was, seq, device };
					found = new m.Restored({ ...before, epoch: snap.epoch });
				}
				// Those on their way into the outbox too, and any made while it was read.
				let unsent: Pending[];
				let kept = { edits: [] as string[], back: [] as TakenBack[], words: 0, along: [] as Op[] };
				let edits: Promise<unknown>;
				do {
					if (!found) kept = await this.#keepFrom(ws, new Set(away), replica);
					edits = this.#edits;
					await edits;
					unsent = await this.#waitingIn(ws);
					if (!found) continue;
					// If it can't be kept, this throws, and the copy stays as it is. What another
					// tab sent or kept while this one waited is no longer in the outbox, and not lost.
					const all = [...waited, ...unsent].filter((p) => !this.#isDone(p));
					await this.#keeping(() => found!.take(all));
					// What is in an open editor and not saved yet goes with the rest.
					saveTyping(true);
				} while (edits !== this.#edits);
				const { edits: done } = this.#owedOf(ws);
				this.#putAway(ws, snap.seq - 1, kept);
				this.#finish(ws, found?.takenBack.keys() ?? []);
				unsent = unsent.filter((p) => !done.has(p.op.opId));
				const left = away.flatMap((id) => this.#letGo(ws, id, replica));
				// It may not have what the edits that wait were a change to.
				if (restored) for (const w of this.#queue) if (w.ws === ws) w.ops = w.ops.map(wholeWords);
				replica.epoch = snap.epoch;
				replica.replaceAll(rows);
				// An editor that has one of these open shows the server's text from here on.
				for (const id of found?.docs ?? []) resetDoc(docKey(id));
				for (const p of unsent) {
					const op = upgrade(p);
					if (!op) continue;
					replica.remote(op.entity, op.id, op.fields, clocksOf(op));
				}
				if (found) m!.sayRestored(this.user ?? '', snap.epoch, found);
				else this.#daysGone(left);
				this.#closed(ws, left, kept.words, !!found || kept.words > 0);
				const { rows: stored, meta, outbox, takenBack, pictures } = local;
				const tables = [stored, meta, outbox, takenBack, pictures];
				this.#owedOf(ws).whole = true;
				try {
					await this.#paid(ws, (owed) =>
						local.transaction('rw', tables, async () => {
							// Asked where nothing comes in between: whoever has the browser next takes
							// it first, and then deletes what is here.
							if (this.#isOver(ws, replica)) return;
							await stored.where('ws').equals(ws).delete();
							await stored.bulkPut(
								// Every row here was just made from the server's JSON or the outbox's
								// plain copies, so none holds reactive state: the deep copy a snapshot
								// makes of 20,000 rows was a fifth of a first sync, and IndexedDB copies
								// what it stores anyway.
								[...replica.rows.values()].map((r) => ({ ws, ...r }))
							);
							await this.#takeOut(ws, owed.edits);
							if (restored) {
								const mine = outbox.where('ws').equals(ws);
								await mine.modify((p) => void (p.op = wholeWords(p.op)));
							}
							await this.#tellRefused(owed);
							if (found?.pictures.length) await pictures.bulkDelete(found.pictures);
							await meta.put({
								ws,
								seq: snap.seq,
								epoch: snap.epoch,
								subnotebooks: snap.subnotebooks ?? {}
							});
						})
					);
				} catch (err) {
					// It is all to be done again, and none of what was taken back may go.
					replica.epoch = was;
					throw found ? new NotKept('Not saved', { cause: err }) : err;
				}
			});
			if (this.#isOver(ws, replica)) return;
			this.#seq.set(ws, snap.seq);
			this.#copies.add(ws);
			this.#epoch.set(ws, snap.epoch);
			this.#subnotebooks.set(ws, snap.subnotebooks ?? {});
			this.#online = true;
			this.#pulled(ws);
			void this.keepComments();
			void this.#forgetHidden(ws);
			markSynced(ws, snap.rows.length);
			if (restored) {
				this.#shelf = fitted(this.#shelf);
				// Undo would put back what the server no longer has, in pieces.
				this.#forgetSteps((s) => s.ws === ws);
				await this.#recount();
				// Which notebooks there are, and who is in them, went back too.
				this.onNotebooksChanged();
				this.#scheduleFlush();
			}
			if (isBehind) void this.pull(ws);
		} finally {
			worked();
			this.#busy--;
		}
	}

	/**
	 * Edits that did not go. They are all in the outbox still. When the server
	 * answered and would not take them, the person is told, once, and they are
	 * sent again later: never quietly left.
	 */
	#notSent(err: unknown) {
		const status = err instanceof ApiError ? err.status : -1;
		const code = err instanceof ApiError ? err.code : '';
		if (status === 401 || ['network', 'other_user', 'update_required'].includes(code))
			return this.#failed(err);
		console.warn('Preston: edits not sent:', err);
		this.#online = true;
		const refused = refusedAgain(this.#sent);
		this.#sent = refused;
		const isUnsaved = this.#unsavedSince !== null;
		if (status === 429 || status === 503) {
			// It said when to send them again.
			// Edits that are not on this device have a message of their own (#tally).
			if (refused.times === 1 && !isUnsaved)
				toasts.show(
					status === 429
						? 'Preston has saved a great deal in the last hour. Your other changes are kept on this device and go in a few minutes.'
						: `${(err as ApiError).message} Your changes are kept on this device until then.`
				);
			const wait = (err as ApiError).retryAfter ?? 60;
			return this.#reconnect(Math.min(3600, Math.max(5, wait)) * 1000);
		}
		// A server starting again answers so for a moment: the second time is told.
		if (refused.times === 2 && status !== 410 && !isUnsaved)
			refused.told = toasts.show(
				`Your latest changes are not saved to the server. ${err instanceof ApiError ? err.message : 'Something went wrong on this device.'} They are kept on this device, and Preston keeps trying to send them.`,
				{ tone: 'error', sticky: true, closable: true }
			);
		this.#reconnect(Math.min(60_000, 1000 * 2 ** refused.times));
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
		if (err instanceof NotKept) {
			// The server answers; it is this device that has to be seen to.
			console.warn('Preston: the copy stays as it is:', err.cause);
			this.#online = true;
			return this.#noRoom(true);
		}
		// So it is when this device could not write what the server said: that is tried again.
		if (!(err instanceof ApiError)) {
			console.warn('Preston: what the server said is not taken in yet:', err);
			return this.#reconnect();
		}
		this.#online = false;
		this.#reconnect();
	}

	// The socket only says when to pull; everything else is HTTP.

	#connect() {
		if (!this.#running || this.#line) return;
		const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/v1/sync/ws`;
		const socket = new WebSocket(url);
		const line: Line = { is: 'opening', socket };
		this.#line = line;
		socket.onopen = () => {
			line.is = 'open';
			this.#retry = 0;
			this.#online = true;
			this.reached++;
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
				notebook?: string;
				seq?: number;
				id?: string;
				doc?: string;
				update?: string;
			};
			if (
				msg.type === 'poke' &&
				msg.notebook &&
				(msg.seq ?? 0) > (this.#seq.get(msg.notebook) ?? 0)
			) {
				void this.pull(msg.notebook);
			} else if (msg.type === 'reset' && msg.notebook && this.replicas.has(msg.notebook)) {
				// What this user may see there changed: the pull answers 410
				// and the notebook loads afresh, rows given and taken alike.
				void this.pull(msg.notebook);
			} else if (msg.type === 'notebooks') {
				this.onNotebooksChanged();
			} else if (msg.type === 'notify') {
				this.onNotify();
			} else if (msg.type === 'settings') {
				this.onSettings();
			} else if (msg.type === 'themes' && typeof msg.id === 'string') {
				this.onThemes(msg.id);
			} else if (msg.type === 'people') {
				this.onPeopleChanged();
			} else if (msg.type === 'presence' && typeof msg.update === 'string') {
				this.#presence.get(`${msg.notebook}/${msg.doc}`)?.heard(msg.update);
			}
		};
		socket.onclose = () => {
			if (this.#line === line) this.#line = null;
			if (!this.#running) return;
			this.#reconnect();
			// A socket refused says nothing of why, and nothing else may be
			// asking: only an answer can tell that the session has ended.
			if (line.is === 'opening')
				void call(api.GET('/me')).catch((err) => {
					if (err instanceof ApiError && err.status === 401) this.#failed(err);
				});
		};
	}

	// Presence: devices say over the socket who
	// has a live document open and where their cursor is. One listener per
	// open document, by notebook/doc.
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
			const socket = this.#line?.socket;
			if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(m));
		};
		return {
			say: (update) => send({ type: 'presence', notebook: ws, doc, update }),
			leave: () => {
				if (this.#presence.get(key) !== entry) return;
				this.#presence.delete(key);
				send({ type: 'leave', notebook: ws, doc });
			}
		};
	}

	/** Called when the user's memberships changed on the server. */
	onNotebooksChanged: () => void = () => {};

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
	 * Called when someone the user shares a notebook with changed their
	 * name or picture, and on every reconnect in case that was missed.
	 */
	onPeopleChanged: () => void = () => {};

	#reconnect(delay?: number) {
		clearTimeout(this.#retryTimer);
		if (!this.#running) return;
		const wait = delay ?? Math.min(30_000, 1000 * 2 ** this.#retry++);
		this.#retryTimer = setTimeout(() => {
			if (!this.#line) this.#connect();
			else {
				void this.flush();
				for (const ws of this.#behind) void this.pull(ws);
			}
		}, wait);
	}
}

/** A row once an edit in it is undone, or has another clock: as takeBack. */
const settled = (row: Row, t: TakenBack): Row | null | undefined =>
	t.redated ? redate(row, t.edit, t.redated) : takeBack(row, t.edit, t.server);

/** An edit as every window hears that it is to be undone: by its row, which the server may not have. */
function asRefused(ws: string, op: Op, replica: Replica | undefined): TakenBack {
	const { opId, entity, id, hlc } = op;
	const fields = Object.fromEntries(Object.keys(op.fields).map((k) => [k, null]));
	return {
		ws,
		edit: { opId, entity, id, hlc, fields },
		note: noteOf(op, replica),
		server: undefined,
		lacking: true,
		unsaid: false,
		at: Date.now()
	};
}

/** The values of the fields an op set. */
function only<T>(values: Record<string, T>, op: Op): Record<string, T> {
	return Object.fromEntries(Object.keys(op.fields).map((k) => [k, values[k]]));
}

function clocksOf(op: Op): Record<string, string> {
	return Object.fromEntries(Object.keys(op.fields).map((k) => [k, op.hlc]));
}

export const engine = new SyncEngine();
/** Notes that all that was made here until now is on its way. */
const noteSent = () => (allSettled.sent = [...(allSettled.sent ?? []).slice(-31), Date.now()]);
allSettled.wait = () => engine.settled();
allSettled.sent = [];
