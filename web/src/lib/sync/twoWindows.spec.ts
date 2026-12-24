// Two windows of one device: each has its own copy in memory, over one IndexedDB
// and one outbox, and one of them sends what both wrote. What the server refuses
// is undone in both, and in the database, and kept in Recovered text once.
import 'fake-indexeddb/auto';
import * as Y from 'yjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Values } from './entities';
import type { Op, OpResult } from './replica.svelte';
import { testStorage } from './testStorage';

let answer: (op: Op) => Partial<OpResult> | null = () => null;
/** The server works out no ID of these, and refuses one that looks as if it did (ids.IsHashed). */
const notWorkedOut = ({ entity, id }: Op): Partial<OpResult> | null =>
	/^(note_update|note_thread|note_comment)$/.test(entity) && /^.{8}-.{4}-8/.test(id)
		? { message: 'The server could not read it.' }
		: null;
/** Refuses a push whole, by throwing. */
let whole: (ops: Op[]) => void = () => {};
let pushed: Op[] = [];
let copies = 0;
/** What others changed, by the server's change number, and how much of it one answer tells. */
let log: { seq: number; entity: string; id: string; fields: Values; clocks: Clocks; gone?: true }[];
let upTo = Infinity;
/** The whole copy the server gives. */
let copy: { seq: number; rows: { entity: string; id: string; fields: Values; clocks: Clocks }[] };
type Clocks = Record<string, string>;

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('../api/client', async (actual) => {
	const client = await actual<typeof import('../api/client')>();
	return {
		...client,
		call: (p: Promise<unknown>) => p,
		api: {
			GET: async (
				path: string,
				{ params }: { params: { query: { epoch?: string; after?: number } } }
			) => {
				if (path.endsWith('/bootstrap')) {
					copies++;
					return { ...copy, epoch: 'e' };
				}
				if (!params.query.epoch) throw new client.ApiError('gone', 'Start again.', 410);
				const { after = 0 } = params.query;
				const seq = Math.max(after, Math.min(upTo, ...log.map((c) => c.seq).slice(-1), Infinity));
				const top = Number.isFinite(seq) ? seq : after;
				return {
					seq: top,
					more: false,
					changes: log.filter((c) => c.seq > after && c.seq <= top)
				};
			},
			POST: async (_: string, { body }: { body: { ops: Op[] } }) => {
				if (body.ops.length) whole(body.ops);
				pushed.push(...body.ops);
				return {
					results: body.ops.map((op) => {
						const no = answer(op) ?? notWorkedOut(op);
						return { opId: op.opId, status: no ? 'rejected' : 'applied', ...no };
					})
				};
			}
		}
	};
});
// Loaded before window and document are stood in for: the editor's code looks at them as it loads.
await import('../recovered/notice');

const ws = 'w1';
const opened: { engine: { stop(): void } }[] = [];

/** Opens a window: everything the app keeps in memory, once more. */
async function open() {
	vi.resetModules();
	const { engine } = await import('./engine.svelte');
	const { local, wipeLocal } = await import('./db');
	const { ApiError } = await import('../api/client');
	const { resetsOf } = await import('./docResets.svelte');
	const { recoveredDB, recoveredFor, textOf } = await import('../recovered/store');
	const { readFresh } = await import('../recovered/read');
	const window = {
		engine,
		local,
		wipeLocal,
		ApiError,
		resetsOf,
		recoveredDB,
		recovered: async () => {
			await readFresh('ada');
			return (await recoveredFor('ada')).map(textOf);
		},
		title: () => engine.replica(ws)!.get('note', 's')?.values.title,
		typed: () => engine.replica(ws)!.noteUpdates('s').length
	};
	engine.user = 'ada';
	opened.push(window);
	return window;
}
type Window = Awaited<ReturnType<typeof open>>;
/** One that leaves the sending to another. */
async function quiet(): Promise<Window> {
	const w = await open();
	vi.spyOn(w.engine, 'flush').mockResolvedValue();
	await w.engine.start([ws]);
	return w;
}

/** Has a window hear nothing of what another is refused, as while it is asleep. */
async function asleep(w: Window) {
	w.engine.stop();
	vi.spyOn(w.local.takenBack, 'orderBy').mockReturnValue({
		last: () => Promise.reject(new Error('asleep'))
	} as never);
	await w.engine.start([ws]);
}

/** A row of typing that adds a paragraph, as an editor sends it. */
function paragraph(words: string): string {
	const doc = new Y.Doc();
	const p = new Y.XmlElement('paragraph');
	const t = new Y.XmlText();
	t.insert(0, words);
	p.insert(0, [t]);
	doc.getXmlFragment('default').push([p]);
	let s = '';
	for (const b of Y.encodeStateAsUpdate(doc)) s += String.fromCharCode(b);
	return btoa(s);
}
/** Makes an edit, and waits until IndexedDB has it. */
async function edit(w: Window, entity: Op['entity'], id: string, fields: Op['fields']) {
	await w.engine.mutate(ws, entity, id, fields);
	await w.engine.unsent();
}
const type = (w: Window, words: string, note = 's') =>
	edit(w, 'note_update', crypto.randomUUID(), {
		note_id: note,
		data: paragraph(words),
		deleted_at: null
	});
/** The title the server has, for a refusal to say. */
let was: { fields: { title: unknown }; clocks: { title: string } };
const refused = (op: Op): Partial<OpResult> => ({
	message: 'Locked.',
	...(op.entity === 'note' ? { row: { entity: 'note', id: op.id, ...was } } : {})
});

let a: Window;
let b: Window;
beforeEach(async () => {
	const kept = new Map<string, string>();
	vi.stubGlobal('localStorage', testStorage(kept));
	vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} });
	vi.stubGlobal('document', { addEventListener: () => {}, removeEventListener: () => {} });
	vi.stubGlobal('location', { protocol: 'http:', host: 'localhost' });
	vi.stubGlobal(
		'WebSocket',
		class {
			close() {}
		}
	);
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	answer = () => null;
	whole = () => {};
	log = [];
	upTo = Infinity;
	copy = { seq: 0, rows: [] };
	a = await open();
	await a.recoveredDB.texts.clear();
	await a.wipeLocal();
	await a.engine.start([ws]);
	await edit(a, 'note', 's', { subnotebook_id: 'b', title: 'Hose', sort_key: 'a0' });
	await edit(a, 'note', 'p', { subnotebook_id: 'b', title: 'Paint', sort_key: 'a1' });
	await edit(a, 'note_field', 'f', { note_id: 's', name: 'Length', kind: 'short_text' });
	// Sent by itself a moment after the last of these, and not again in the middle of a test.
	const sent = vi.spyOn(a.engine, 'flush');
	await type(a, 'It leaks.');
	sent.mockClear();
	await vi.waitFor(() => expect(sent).toHaveBeenCalled());
	await sent.mock.results[0].value;
	sent.mockRestore();
	const row = a.engine.replica(ws)!.get('note', 's')!;
	was = { fields: { title: 'Hose' }, clocks: { title: row.clocks.title } };
	b = await quiet();
	pushed = [];
	copies = 0;
});
afterEach(() => {
	for (const w of opened.splice(0)) w.engine.stop();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

const stored = async (note = 's') =>
	(await a.local.rows.where('ws').equals(ws).toArray()).filter(
		(r) => r.entity === 'note_update' && r.values.note_id === note
	).length;
const storedTitle = async () => (await a.local.rows.get([ws, 'note', 's']))?.values.title;

describe('an edit refused that another window made', () => {
	it('is undone in both windows and in the database, and kept once', async () => {
		answer = refused;
		await type(b, 'Ask Sam.');
		await type(b, 'Two coats.', 'p');
		await edit(b, 'note', 's', { title: 'Green hose' });
		expect(b.typed()).toBe(2);
		await a.engine.flush();

		await vi.waitFor(() => expect(b.typed()).toBe(1));
		expect(b.title()).toBe('Hose');
		expect(b.engine.replica(ws)!.noteUpdates('p')).toEqual([]);
		// Its editors build the documents again, without the refused words.
		expect(b.resetsOf('note:s')).toBe(1);
		expect(b.resetsOf('note:p')).toBe(1);
		expect(await stored()).toBe(1);
		expect(await stored('p')).toBe(0);
		expect(await storedTitle()).toBe('Hose');
		expect(await a.local.outbox.count()).toBe(0);
		const kept = (await a.recovered()).join('\n');
		for (const words of ['Ask Sam.', 'Two coats.', 'Green hose'])
			expect(kept.split(words)).toHaveLength(2);

		// A window opened after it has none of it either.
		const c = await quiet();
		expect(c.typed()).toBe(1);
		expect(c.title()).toBe('Hose');
	});

	it('is undone in the database when the window that made it has closed', async () => {
		answer = refused;
		await type(b, 'Ask Sam.');
		await edit(b, 'note', 's', { title: 'Green hose' });
		b.engine.stop();
		await a.engine.flush();
		expect(await stored()).toBe(1);
		expect(await storedTitle()).toBe('Hose');
		expect((await a.recovered()).join('\n')).toContain('Ask Sam.');
	});

	it('leaves alone the document of a window that did not have it', async () => {
		answer = (op) => (op.fields.data === mine ? null : refused(op));
		await type(b, 'Ask Sam.');
		await type(a, 'New washer.');
		const mine = (await a.local.outbox.toArray()).at(-1)!.op.fields.data;
		await a.engine.flush();
		await vi.waitFor(() => expect(b.typed()).toBe(1));
		// The sender may be typing there, and its words are good.
		expect(a.resetsOf('note:s')).toBe(0);
		expect(a.typed()).toBe(2);
	});

	it('takes back none of the good edits after it', async () => {
		answer = (op) => (op.fields.title === 'Green hose' ? refused(op) : null);
		await edit(b, 'note', 's', { title: 'Green hose' });
		await edit(b, 'note', 's', { title: 'Blue hose' });
		await a.engine.flush();
		await vi.waitFor(async () => expect(await a.local.takenBack.count()).toBe(1));
		await b.engine.pull(ws);
		expect(b.title()).toBe('Blue hose');
		expect(await storedTitle()).toBe('Blue hose');
	});

	it('does not come back with an edit made before the window heard of it', async () => {
		answer = (op) => (op.fields.title ? refused(op) : null);
		await asleep(b);
		await edit(b, 'note', 's', { title: 'Green hose' });
		await a.engine.flush();
		expect(await storedTitle()).toBe('Hose');
		// It takes along what it changed, and not the refused title.
		await edit(b, 'note', 's', { aliases: ['Pipe'] });
		expect(await storedTitle()).toBe('Hose');
		await b.engine.pull(ws);
		expect(b.title()).toBe('Hose');
		await b.engine.unsent();
		await a.engine.flush();
		expect(await a.local.rows.get([ws, 'note', 's'])).toMatchObject({
			values: { title: 'Hose', aliases: ['Pipe'] }
		});
		expect(b.engine.replica(ws)!.note('s')?.aliases).toEqual(['Pipe']);
	});

	it('is undone by the next window when the one that sent it closes first', async () => {
		answer = refused;
		await type(b, 'Ask Sam.');
		// Gone after the words were kept and before anything was written.
		vi.spyOn(a.local, 'transaction').mockRejectedValue(new Error('closed') as never);
		await a.engine.flush();
		a.engine.stop();
		expect(await b.local.outbox.count()).toBe(1);
		expect(b.typed()).toBe(2);
		vi.mocked(b.engine.flush).mockRestore();
		await b.engine.flush();
		expect(b.typed()).toBe(1);
		expect(await stored()).toBe(1);
		expect(await b.local.outbox.count()).toBe(0);
		expect(await b.recovered()).toEqual(['Ask Sam.']);
	});

	it('is undone before the window that made it sends anything, though it was told nothing', async () => {
		answer = refused;
		await asleep(b);
		await type(b, 'Ask Sam.');
		await a.engine.flush();
		a.engine.stop();
		await new Promise((r) => setTimeout(r, 50));
		expect(b.typed()).toBe(2);
		vi.mocked(b.engine.flush).mockRestore();
		await b.engine.flush();
		expect(b.typed()).toBe(1);
		expect(b.resetsOf('note:s')).toBe(1);
	});

	it('stays undone when a window that never heard of it wrote its row again and closed', async () => {
		answer = refused;
		await edit(b, 'note', 's', { title: 'Green hose' });
		const row = (await a.local.rows.get([ws, 'note', 's']))!;
		expect(row.values.title).toBe('Green hose');
		await a.engine.flush();
		await vi.waitFor(() => expect(b.title()).toBe('Hose'));
		b.engine.stop();
		await a.engine.unsent();
		await a.local.rows.put(row);
		const c = await quiet();
		expect(c.title()).toBe('Hose');
		expect(await storedTitle()).toBe('Hose');
	});

	it.each([0, 1, 2, 4, 8, 16, 32])(
		'is not in a window that opens at that moment (%i steps in)',
		async (n) => {
			answer = refused;
			await type(b, 'Ask Sam.');
			const c = await open();
			vi.spyOn(c.engine, 'flush').mockResolvedValue();
			const sent = a.engine.flush();
			for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
			await Promise.all([sent, c.engine.start([ws])]);
			await vi.waitFor(() => expect(c.typed()).toBe(1));
		}
	);

	it('has every window start its copy again when the server could not say what it has', async () => {
		whole = (ops) => {
			if (ops.some((op) => op.fields.title === 'Green hose'))
				throw new a.ApiError('invalid', 'The request could not be read.', 400);
		};
		await edit(b, 'note', 's', { title: 'Green hose' });
		await a.engine.flush();
		await vi.waitFor(() => expect(copies).toBe(2));
		await vi.waitFor(() => expect(b.title()).toBeUndefined());
	});

	it('is known no more once the same edit was taken after all', async () => {
		answer = refused;
		await edit(b, 'note', 's', { title: 'Green hose' });
		const [{ op, schema }] = await a.local.outbox.toArray();
		await a.engine.flush();
		expect(await a.local.takenBack.count()).toBe(1);
		// The journal had it too, and it went again after the lock was taken off.
		answer = () => null;
		await a.local.outbox.add({ ws, op, schema });
		await a.engine.flush();
		expect(await a.local.takenBack.count()).toBe(0);
	});
});

describe('a note or a thing on one that is not there for this person', () => {
	const away = (): Partial<OpResult> => ({ code: 'not_allowed', message: 'No.' });

	it('leaves every window whole, with what each was typing there', async () => {
		const told: string[][] = [];
		b.engine.onNotesGone = (_, notes) => void told.push(notes.map((n) => n.id));
		answer = (op) => (op.id === 's' ? away() : null);
		await edit(b, 'note_field', 'g', { note_id: 's', name: 'Color', value: 'Green' });
		await edit(b, 'note', 's', { title: 'Green hose' });
		// In an editor of that window, and not yet in its outbox.
		const { openText } = await import('./openTexts');
		let left = 'Ask Sam.';
		const shut = openText({
			save: () => {
				if (left) void type(b, left);
				left = '';
			}
		});
		await a.engine.flush();
		await vi.waitFor(() => expect(b.engine.replica(ws)!.note('s')).toBeUndefined());
		shut();
		await b.engine.unsent();
		expect(b.engine.replica(ws)!.rowsOnNote('s')).toEqual([]);
		expect(told).toEqual([['s']]);
		await vi.waitFor(async () =>
			expect(
				(await a.local.rows.toArray()).filter((r) => r.id === 's' || r.values.note_id === 's')
			).toEqual([])
		);
		expect(a.engine.replica(ws)!.note('p')).toBeTruthy();
		const kept = (await a.recovered()).join('\n');
		for (const words of ['Green hose', 'Ask Sam.']) expect(kept.split(words)).toHaveLength(2);
	});

	it('is let go of in the window that made it, and its note is not', async () => {
		answer = (op) => (op.id === 'f' ? away() : null);
		await edit(b, 'note_field', 'f', { value: 'Twenty feet' });
		await a.engine.flush();
		await vi.waitFor(() => expect(b.engine.replica(ws)!.noteFields('s')).toEqual([]));
		await b.engine.unsent();
		expect(await a.local.rows.get([ws, 'note_field', 'f'])).toBeUndefined();
		expect(b.title()).toBe('Hose');
		expect(await a.recovered()).toEqual(['Twenty feet']);
	});
});

describe('a window that has not heard yet what is new', () => {
	// It pulls as it opens, and from then on only when a test says so.
	beforeEach(() => b.engine.pull(ws));
	const stored = (id: string) => a.local.rows.get([ws, 'note', id]);
	/** Someone else changes a note, or it goes from this person's sight. */
	function tell(id: string, fields: Values | null) {
		const at = `${Date.now() + 10_000 + log.length}-0000-elsewhere`;
		const clocks = Object.fromEntries(Object.keys(fields ?? {}).map((k) => [k, at]));
		const change = { seq: log.length + 1, entity: 'note', id, fields: fields ?? {}, clocks };
		log.push(fields ? change : { ...change, gone: true });
	}

	it('changes in a row what it was asked to, and nothing else', async () => {
		tell('s', { subnotebook_id: 'shed' });
		tell('p', { deleted_at: '2026-01-01T00:00:00Z' });
		await a.engine.pull(ws);
		await edit(b, 'note', 's', { title: 'Green hose' });
		await b.engine.together(ws, () => {
			void b.engine.mutate(ws, 'note', 'p', { title: 'White paint' });
			void b.engine.mutate(ws, 'note', 's', { aliases: ['Pipe'] });
		});
		await b.engine.unsent();
		expect((await stored('s'))?.values).toMatchObject({
			...{ title: 'Green hose', aliases: ['Pipe'], subnotebook_id: 'shed' }
		});
		expect((await stored('p'))?.values).toMatchObject({
			...{ title: 'White paint', deleted_at: '2026-01-01T00:00:00Z' }
		});
	});

	it('brings back nothing that has gone, in whole or in part', async () => {
		tell('s', null);
		await a.engine.pull(ws);
		expect(await stored('s')).toBeUndefined();
		await edit(b, 'note', 's', { title: 'Green hose' });
		expect(await stored('s')).toBeUndefined();
		// It is sent all the same, and the server says what becomes of it.
		expect((await b.engine.unsent()).map((p) => p.op.fields)).toEqual([{ title: 'Green hose' }]);
	});

	it.each([
		['before it is back in sight', true],
		['only after', false]
	])(
		'shows no words that went to Recovered text with their note, heard of %s',
		async (_, first) => {
			const rows = a.engine
				.replica(ws)!
				.rowsOnNote('s')
				.concat(a.engine.replica(ws)!.get('note', 's')!);
			await asleep(b);
			await b.engine.pull(ws);
			await edit(b, 'note', 's', { title: 'Green hose' });
			await type(b, 'Ask Sam.');
			expect(b.typed()).toBe(2);
			tell('s', null);
			if (first) await a.engine.pull(ws);
			// Back again, the server says all of it, and no word of its having been away.
			log = rows.map(({ values, ...r }, i) => ({ ...r, seq: 2 + i, fields: values }));
			if (!first) {
				// The answer to the other window was on its way for longer.
				await b.engine.pull(ws);
				const back = log;
				log = [{ seq: 1, entity: 'note', id: 's', fields: {}, clocks: {}, gone: true }];
				await a.engine.pull(ws);
				log = back;
			}
			await a.engine.pull(ws);
			await b.engine.pull(ws);
			for (const w of [a, b]) {
				if (w === b && !first) continue;
				expect([w.title(), w.typed()]).toEqual(['Hose', 1]);
			}
			// A window that knew the note was back already has its copy made again.
			expect(copies).toBe(first ? 0 : 1);
			await b.engine.unsent();
			expect(await storedTitle()).toBe(first ? 'Hose' : undefined);
			expect((await a.recovered()).join()).toMatch(/Green hose[^]*Ask Sam\./);
		}
	);

	it('leaves what is written already as it is when it hears of a part of it', async () => {
		tell('s', { subnotebook_id: 'shed' });
		tell('s', { subnotebook_id: 'attic' });
		tell('p', { title: 'White paint' });
		tell('p', null);
		await a.engine.pull(ws);
		upTo = 3;
		await b.engine.pull(ws);
		expect(b.engine.replica(ws)!.note('p')?.title).toBe('White paint');
		expect((await a.local.meta.get(ws))?.seq).toBe(4);
		expect((await stored('s'))?.values.subnotebook_id).toBe('attic');
		expect(await stored('p')).toBeUndefined();
		tell('s', { title: 'Hose again' });
		upTo = Infinity;
		await b.engine.pull(ws);
		expect(await a.local.meta.get(ws)).toMatchObject({ seq: 5 });
		expect((await stored('s'))?.values).toMatchObject({
			...{ title: 'Hose again', subnotebook_id: 'attic' }
		});
	});
});

describe('the copy on the device, made again by a window that knew less', () => {
	/** Another window opens, and puts the whole copy it has from the server in the place of the rows. */
	async function madeAgain() {
		await a.local.meta.put({ ws, seq: 0 });
		const later = log;
		log = [];
		const c = await quiet();
		await c.engine.pull(ws);
		expect(copies).toBe(1);
		expect(await storedTitle()).toBeUndefined();
		log = later;
	}
	/** What a window has that opens on it with no word from the server. */
	const copied = async () => ({
		seq: (await a.local.meta.get(ws))?.seq,
		title: await storedTitle()
	});
	const clockOf = (w: Window) => w.engine.replica(ws)!.get('note', 's')!.clocks.title;

	it('has an edit of this window again when the server tells of it', async () => {
		await a.engine.pull(ws);
		const clocks = { title: clockOf(a) };
		await madeAgain();
		log = [{ seq: 1, entity: 'note', id: 's', fields: { title: 'Hose' }, clocks }];
		await a.engine.pull(ws);
		expect(await copied()).toEqual({ seq: 1, title: 'Hose' });
	});

	it('shows what waits to be sent, though it is not in the rows', async () => {
		await a.engine.pull(ws);
		vi.spyOn(a.engine, 'flush').mockResolvedValue();
		const before = await a.local.rows.toArray();
		await edit(b, 'note', 's', { title: 'Green hose' });
		await type(b, 'Ask Sam.');
		await edit(b, 'note', 'new', { subnotebook_id: 'b', title: 'Rake', sort_key: 'a2' });
		// The copy was read before these were made, and written after.
		await a.local.rows.clear();
		await a.local.rows.bulkPut(before);
		const c = await quiet();
		expect(c.title()).toBe('Green hose');
		expect(c.typed()).toBe(2);
		expect(c.engine.replica(ws)!.note('new')?.title).toBe('Rake');
		expect(await a.local.outbox.count()).toBe(3);
	});

	it('is brought up to date by a window that has heard more, and is not left behind', async () => {
		const at = `${Date.now() + 10_000}-0000-elsewhere`;
		const told = (seq: number, id: string, title: string) =>
			log.push({ seq, entity: 'note', id, fields: { title }, clocks: { title: at } });
		told(1, 's', 'Green hose');
		await a.engine.pull(ws);
		await madeAgain();
		told(2, 'p', 'White paint');
		await a.engine.pull(ws);
		// What came between, which the copy lacked, is asked for again.
		expect(await copied()).toEqual({ seq: 2, title: 'Green hose' });
		expect((await a.local.rows.get([ws, 'note', 'p']))?.values.title).toBe('White paint');
	});
});

describe('the copy on the device, deleted by another window', () => {
	const at = `${Date.now() + 10_000}-0000-elsewhere`;
	const theirs = {
		entity: 'note',
		id: 'p',
		fields: { title: 'White paint' },
		clocks: { title: at }
	};
	/** All the server has, and what has just changed there. */
	beforeEach(async () => {
		await a.engine.pull(ws);
		copy.rows = [...a.engine.replica(ws)!.rows.values()].map(({ entity, id, values, clocks }) => ({
			...{ entity, id, clocks: { ...clocks }, fields: { ...values } }
		}));
		await a.local.rows.where('ws').equals(ws).delete();
		await a.local.meta.delete(ws);
	});

	it('is made anew whole, and not of what changes next', async () => {
		log = [{ seq: 1, ...theirs }];
		await a.engine.pull(ws);
		expect(await storedTitle()).toBe('Hose');
		expect(await stored()).toBe(1);
		expect(copies).toBe(1);
		await vi.waitFor(async () => expect((await a.local.meta.get(ws))?.epoch).toBe('e'));
		const c = await quiet();
		expect(c.title()).toBe('Hose');
	});

	it('keeps what is written meanwhile, which is sent', async () => {
		log = [{ seq: 1, ...theirs }];
		await type(b, 'Ask Sam.');
		await a.engine.pull(ws);
		await b.engine.pull(ws);
		expect(b.typed()).toBe(2);
		expect((await b.engine.unsent()).map((p) => p.op.entity)).toEqual(['note_update']);
		expect(await stored()).toBe(2);
	});
});

describe('edits made in two windows', () => {
	const clockOf = (w: Window) => w.engine.replica(ws)!.get('note', 's')!.clocks.title;

	it('come in the order they were made, though someone else’s clock is ahead of both', async () => {
		const ahead = `${Date.now() + 30_000}-0000-elsewhere`;
		for (const w of [a, b])
			w.engine.replica(ws)!.remote('note', 's', { title: 'Theirs' }, { title: ahead });
		await edit(a, 'note', 's', { title: 'First' });
		await edit(b, 'note', 's', { title: 'Second' });
		expect(clockOf(b) > clockOf(a)).toBe(true);
		expect(await storedTitle()).toBe('Second');
	});

	it('never have one clock, even with no way to know of each other', async () => {
		vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
			throw new DOMException('No room.', 'QuotaExceededError');
		});
		const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
		await edit(a, 'note', 's', { title: 'First' });
		await edit(b, 'note', 's', { title: 'Second' });
		now.mockRestore();
		expect(clockOf(b)).not.toBe(clockOf(a));
	});
});

describe('a day whose ID is used up, written in two windows', () => {
	const day = '2026-11-07';
	async function ids() {
		const { dayNoteId } = await import('../daily/ids');
		return [1, 2].map((n) => dayNoteId(ws, 'ada', day, n));
	}
	const refuse = (one: string) => (op: Op) =>
		op.id === one && 'day' in op.fields
			? { code: 'id_used_up', message: 'Used up.' }
			: op.id === one || op.fields.note_id === one
				? { code: 'not_allowed', message: 'Gone.' }
				: null;
	const make = (w: Window, id: string) =>
		edit(w, 'note', id, { day, created_by: 'ada', title: '', sort_key: 'a5', deleted_at: null });
	/** What the server was sent for a note, but for what it refused. */
	const sentTo = (id: string) => {
		const doc = new Y.Doc();
		for (const op of pushed)
			if (op.entity === 'note_update' && op.fields.note_id === id)
				Y.applyUpdate(
					doc,
					Uint8Array.from(atob(String(op.fields.data)), (c) => c.charCodeAt(0))
				);
		return doc
			.getXmlFragment('default')
			.toArray()
			.map((p) => (p as Y.XmlElement).toArray().join(''))
			.sort();
	};

	it('has the words of both in the next, once', async () => {
		const [one, two] = await ids();
		answer = refuse(one);
		await make(a, one);
		await type(a, 'From one window.', one);
		await type(b, 'From the other.', one);
		await a.engine.flush();
		await vi.waitFor(() => expect(b.engine.replica(ws)!.get('note', one)).toBeUndefined());
		await b.engine.unsent();
		await a.engine.flush();
		expect(sentTo(two)).toEqual(['From one window.', 'From the other.']);
		expect(await a.recovered()).toEqual([]);
		expect(await a.local.outbox.count()).toBe(0);
	});

	it('has what the other wrote before it heard, sent after the first was refused', async () => {
		const [one, two] = await ids();
		answer = refuse(one);
		await asleep(b);
		await make(a, one);
		await make(b, one);
		await a.engine.flush();
		await type(b, 'Written late.', one);
		await a.engine.flush();
		await a.engine.flush();
		expect(sentTo(two)).toEqual(['Written late.']);
		expect(pushed.some((op) => op.id === two && op.fields.day === day)).toBe(true);
		expect(await a.recovered()).toEqual([]);
		expect(await a.local.outbox.count()).toBe(0);
	});
});
