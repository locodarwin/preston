// What a device keeps when the server was restored from a backup, through the engine:
// the server and IndexedDB are stand-ins. The real thing is in e2e/restored.e2e.ts.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import type { Entity, Values } from '../sync/entities';
import type { Op } from '../sync/replica.svelte';

interface Kept {
	entity: Entity;
	id: string;
	fields: Values;
	clocks: Record<string, string>;
	seq: number;
}
/** What the server has, who may see it, and the backups it was restored from. */
let server: {
	epoch: string;
	seq: number;
	rows: Map<string, Kept>;
	/** Rows this person is not sent. */
	hidden: Set<string>;
	open: boolean;
	members: boolean;
	restores: { was: string; seq: number; from: number }[];
};
let offline = false;
/** Whether it can't make out any edit it is sent. */
let puzzled = false;
/** Called with the path of each request, before it is answered. */
let asked: (path: string) => void | Promise<void> = () => {};
let pushed: Op[] = [];
let ticks = 1_790_000_000_000;
let epochs = 0;
/** An epoch as the server makes one: it starts with the time. */
const newEpoch = (at: number) => {
	const t = at.toString(16).padStart(12, '0');
	return `${t.slice(0, 8)}-${t.slice(8)}-7000-8000-${String(++epochs).padStart(12, '0')}`;
};

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/paths', () => ({ resolve: (p: string) => p }));
vi.mock('../drawingPaint', () => ({
	pictureOf: async (_: string, shapes: { id: string }[], name: string) =>
		`<svg>${name}: ${shapes.map((s) => s.id).join(' ')}</svg>`
}));
vi.mock('../api/client', async (actual) => {
	const real = await actual<typeof import('../api/client')>();
	const reach = async (path: string) => {
		await asked(path);
		if (offline) throw new real.ApiError('network', 'No network.', 0);
	};
	const gone = () => new real.ApiError('gone', 'Start again.', 410);
	const sent = (r: Kept) => ({ ...r, fields: { ...r.fields }, clocks: { ...r.clocks } });
	const visible = () =>
		[...server.rows.values()].filter(
			(r) =>
				!server.hidden.has(r.id) &&
				!server.hidden.has(String(r.fields.note_id)) &&
				!server.hidden.has(String(r.fields.subnotebook_id))
		);
	return {
		...real,
		call: (p: Promise<unknown>) => p,
		api: {
			GET: async (path: string, o?: { params: { query?: { after: number; epoch?: string } } }) => {
				await reach(path);
				const { epoch, seq } = server;
				if (path === '/auth/state') return { epoch };
				if (path.endsWith('/bootstrap'))
					return { seq, epoch, subnotebooks: {}, rows: visible().map(sent) };
				const { after, epoch: theirs } = o!.params.query!;
				if (theirs !== epoch || after > seq) throw gone();
				return {
					seq,
					more: false,
					changes: visible()
						.filter((r) => r.seq > after)
						.map(sent)
				};
			},
			POST: async (
				path: string,
				{ body }: { body: { ops: Op[]; epoch?: string; seq: number; rows: Asked[] } }
			) => {
				await reach(path);
				if (path.endsWith('/held')) return heldBy(body.epoch!, body.seq, body.rows);
				if (body.epoch && (body.epoch !== server.epoch || body.seq > server.seq)) throw gone();
				if (puzzled && body.ops.length)
					throw new real.ApiError('validation_failed', 'That makes no sense.', 422);
				pushed.push(...body.ops);
				return {
					results: body.ops.map((op) => {
						const note = op.fields.note_id;
						if (typeof note === 'string' && !visible().some((r) => r.id === note))
							return { opId: op.opId, status: 'rejected', code: 'not_allowed', message: 'Gone.' };
						write(op.entity, op.id, op.fields, op.hlc);
						return { opId: op.opId, status: 'applied' };
					})
				};
			}
		}
	};
});

interface Asked {
	entity: Entity;
	id: string;
	clocks: string[];
}
function heldBy(epoch: string, seq: number, rows: Asked[]) {
	const i = server.restores.findIndex((r) => r.was === epoch);
	const since = i < 0 ? [] : server.restores.slice(i);
	const known = rows.filter(({ entity, id, clocks }) => {
		const r = server.rows.get(`${entity}/${id}`);
		return r && Object.values(r.clocks).some((c) => clocks.includes(c));
	});
	return {
		notebook: server.open ? 'open' : known.length ? 'closed' : 'unknown',
		members: server.members,
		behind: since.length > 0 && since.every((r) => seq <= r.seq),
		...(since.length
			? { since: new Date(Math.min(...since.map((r) => r.from))).toISOString() }
			: {}),
		closed: server.open
			? known.filter((r) => server.hidden.has(r.id) || server.hidden.has(where(r))).map((r) => r.id)
			: []
	};
}
const where = (r: Asked) =>
	String(server.rows.get(`${r.entity}/${r.id}`)!.fields.subnotebook_id ?? '');

function write(entity: Entity, id: string, fields: Values, hlc: string) {
	const key = `${entity}/${id}`;
	const had = server.rows.get(key);
	const row = {
		entity,
		id,
		fields: { ...had?.fields },
		clocks: { ...had?.clocks },
		seq: ++server.seq
	};
	for (const [k, v] of Object.entries(fields))
		if (hlc > (row.clocks[k] ?? '')) {
			row.fields[k] = v;
			row.clocks[k] = hlc;
		}
	server.rows.set(key, row);
}
/** Someone else writes something, from another device. */
const theirs = (entity: Entity, id: string, fields: Values) =>
	write(entity, id, { deleted_at: null, ...fields }, `${++ticks}-0000-elsewhere`);

function backUp() {
	const { seq, rows } = server;
	return { seq, rows: new Map(rows), from: ticks };
}
function restore(to: ReturnType<typeof backUp>) {
	const was = server.epoch;
	server.epoch = newEpoch(++ticks);
	server.seq = to.seq;
	server.rows = new Map(to.rows);
	server.restores.push({ was, seq: to.seq, from: to.from });
}

const { engine } = await import('../sync/engine.svelte');
const { local, wipeLocal } = await import('../sync/db');
const { toBase64, fromBase64 } = await import('../sync/docRows');
const { draftsOf, keepDraft } = await import('../sync/commentDrafts');
const { createNote } = await import('../sync/notes');
const { openText } = await import('../sync/openTexts');
const { recoveredDB, recoveredFor, textOf } = await import('./store');
const { keepForLater } = await import('./restored');
const { resetsNow } = await import('../sync/docResets.svelte');
const { toasts } = await import('../toasts.svelte');
const { setAliases } = await import('../sync/notes');
await import('./read');

const ws = 'w1';
const MISSING = 'The server was restored from a backup that does not have this.';
const GONE = 'What this belongs to is gone, or is no longer shared with you.';
const lib = () => engine.replica(ws)!;

/** A person at a keyboard: what they type in a note is one Yjs client's. */
function typist() {
	const doc = new Y.Doc();
	let had = Y.encodeStateVector(doc);
	return {
		hears: (rows: string[]) => {
			for (const r of rows) Y.applyUpdate(doc, fromBase64(r));
			had = Y.encodeStateVector(doc);
		},
		types: (words: string) => {
			const p = new Y.XmlElement('paragraph');
			p.insert(0, [new Y.XmlText(words)]);
			doc.getXmlFragment('default').push([p]);
			const row = toBase64(Y.encodeStateAsUpdate(doc, had));
			had = Y.encodeStateVector(doc);
			return row;
		}
	};
}
let me = typist();
let ben = typist();
let rows = 0;
/** This person types in a note. */
const type = (note: string, words: string, by = me) =>
	engine.mutate(ws, 'note_update', `mine-${++rows}`, {
		note_id: note,
		data: by.types(words),
		deleted_at: null
	});
const benTypes = (note: string, words: string) =>
	theirs('note_update', `bens-${++rows}`, { note_id: note, data: ben.types(words) });
const note = (id: string, more: Values = {}) =>
	theirs('note', id, { title: id, subnotebook_id: 'house', sort_key: 'a0', body: '', ...more });
/** What a note says, as the server has it. */
function says(id: string) {
	const doc = new Y.Doc();
	for (const r of server.rows.values())
		if (r.entity === 'note_update' && r.fields.note_id === id)
			Y.applyUpdate(doc, fromBase64(String(r.fields.data)));
	return [...doc.getXmlFragment('default').toArray()].map((p) =>
		(p as Y.XmlElement).toArray().join('')
	);
}

async function pull() {
	await engine.pull(ws);
	await engine.flush();
}
/** What is in Recovered text, once it is all read. */
async function kept(user = 'ada') {
	await (await import('./read')).readFresh(user);
	return recoveredFor(user);
}
const words = async () => (await kept()).map(textOf).join('\n');
const said = () => toasts.items.map((t) => t.message).join('\n');

beforeEach(async () => {
	const saved = new Map<string, string>();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => saved.get(k) ?? null,
		setItem: (k: string, v: string) => void saved.set(k, v),
		removeItem: (k: string) => void saved.delete(k)
	});
	const target = { addEventListener: () => {}, removeEventListener: () => {} };
	vi.stubGlobal('window', target);
	vi.stubGlobal('location', { protocol: 'http:', host: 'localhost' });
	vi.stubGlobal(
		'WebSocket',
		class {
			static OPEN = 1;
			readyState = 0;
			close() {}
		}
	);
	server = {
		epoch: newEpoch(ticks),
		seq: 0,
		rows: new Map(),
		hidden: new Set(),
		open: true,
		members: true,
		restores: []
	};
	offline = puzzled = false;
	asked = () => {};
	pushed = [];
	me = typist();
	ben = typist();
	engine.onNotebooksChanged = () => {};
	for (const t of [...toasts.items]) toasts.dismiss(t.id);
	await wipeLocal();
	await recoveredDB.texts.clear();
	engine.user = 'ada';
	theirs('subnotebook', 'house', { name: 'House', sort_key: 'a0' });
	note('hose');
	benTypes('hose', 'It leaks.');
	me.hears([String(server.rows.get(`note_update/bens-${rows}`)!.fields.data)]);
	await engine.start([ws]);
});
afterEach(() => {
	vi.restoreAllMocks();
	engine.stop();
	vi.unstubAllGlobals();
});

/** Something written and sent since a backup, which this gives. */
async function newer() {
	const backup = backUp();
	await type('hose', 'At the tap.');
	await engine.flush();
	await pull();
	return backup;
}

describe('what the server lost', () => {
	it('is kept, whoever wrote it, and the server is not sent it again', async () => {
		const backup = backUp();
		await type('hose', 'At the tap.');
		await engine.mutate(ws, 'note', 'hose', { title: 'Green hose' });
		note('paint', { title: 'Paint', created_by: 'ben' });
		theirs('note_update', 'paint-text', { note_id: 'paint', data: ben.types('White.') });
		theirs('note_field', 'f1', {
			note_id: 'hose',
			name: 'Length',
			kind: 'short_text',
			value: 'Twenty feet'
		});
		theirs('note_thread', 't1', { note_id: 'hose', quote: '' });
		theirs('note_comment', 'c1', { note_id: 'hose', thread_id: 't1', body: 'Which tap?' });
		theirs('note_template', 'tpl', { name: 'Tool', body: 'Bought:', fields: [] });
		theirs('dictionary_word', 'd1', { word: 'spigot', subnotebook_id: 'house' });
		theirs('saved_search', 'q1', { user_id: 'ada', name: 'Taps', query: 'spigot -old' });
		theirs('note_drawing', 'dr', { note_id: 'hose', name: 'Garden' });
		const box = { x: 0, y: 0, w: 1, h: 1 };
		theirs('drawing_shape', 's1', {
			note_id: 'hose',
			drawing_id: 'dr',
			kind: 'rect',
			text: 'Shed',
			box
		});
		theirs('note', 'note', { title: 'Mine', unfiled_by: 'ada', sort_key: 'a0' });
		await engine.flush();
		await pull();
		pushed = [];
		restore(backup);
		await pull();

		expect(lib().note('hose')?.title).toBe('hose');
		expect(says('hose')).toEqual(['It leaks.']);
		expect(pushed).toEqual([]);
		const all = await kept();
		expect(all.every((r) => r.why === MISSING)).toBe(true);
		expect(all.map((r) => [r.kind, r.name, textOf(r)]).sort()).toEqual([
			['comment', 'Green hose', 'Which tap?'],
			['drawing', 'Green hose', 'Name:\nGarden\n\nText:\nShed'],
			['note', 'Green hose', 'Title:\nGreen hose\n\nLength:\nTwenty feet\n\nText:\nAt the tap.'],
			['note', 'Mine', 'Mine'],
			['note', 'Paint', 'Title:\nPaint\n\nText:\nWhite.'],
			['search', '', 'Name:\nTaps\n\nWords:\nspigot -old'],
			['template', 'Tool', 'Name:\nTool\n\nText:\nBought:'],
			['word', '', 'spigot']
		]);
		expect(all.find((r) => r.kind === 'drawing')?.file?.bytes).toBe('<svg>Garden: s1</svg>');
		await vi.waitFor(() => expect(said()).toContain('is kept in Recovered text'));
		expect(resetsNow('note:hose')).toBeGreaterThan(0);
	});

	it('is kept once, however often the same is found', async () => {
		const backup = backUp();
		await type('hose', 'At the tap.');
		await engine.flush();
		await pull();
		// The page closes after it was kept, and before the copy was replaced.
		const put = vi.spyOn(local.meta, 'put').mockRejectedValue(new Error('No room.'));
		restore(backup);
		await engine.pull(ws);
		put.mockRestore();
		engine.stop();
		await engine.start([ws]);
		await pull();
		// The same backup once more, and a restore with nothing new here.
		restore(backup);
		await pull();
		expect((await kept()).map(textOf)).toEqual(['At the tap.']);
	});

	it('is what was written since the last restore, after another', async () => {
		const backup = backUp();
		await type('hose', 'At the tap.');
		await engine.flush();
		await pull();
		restore(backup);
		await pull();
		const other = typist();
		other.hears([...server.rows.values()].map((r) => String(r.fields.data ?? '')).filter(Boolean));
		await type('hose', 'At the back door.', other);
		await engine.flush();
		await pull();
		restore(backup);
		await pull();
		expect((await kept()).map(textOf).sort()).toEqual(['At the back door.', 'At the tap.']);
	});

	it('is kept of a notebook the backup does not have, and nothing before the server says so', async () => {
		note('paint', { title: 'Paint' });
		await pull();
		const { epoch } = server;
		server = { ...server, open: false, rows: new Map(), epoch: newEpoch(++ticks) };
		server.restores = [{ was: epoch, seq: 0, from: ticks - 1000 }];
		offline = true;
		await engine.setNotebooks([]);
		await engine.kept();
		expect(await kept()).toEqual([]);
		expect(await local.rows.count()).toBeGreaterThan(0);
		offline = false;
		await engine.setNotebooks([]);
		await engine.kept();
		expect(await words()).toMatch(/It leaks\.[^]*House|House[^]*It leaks\./);
		expect(await words()).toContain('Paint');
		expect(await local.rows.count()).toBe(0);
	});

	it('is what differs from the server, also where someone wrote after the restore', async () => {
		const backup = backUp();
		theirs('note', 'hose', { title: 'Green hose' });
		await pull();
		restore(backup);
		write('note', 'hose', { title: 'Red hose' }, `${Date.now()}-0000-elsewhere`);
		await pull();
		expect(lib().note('hose')?.title).toBe('Red hose');
		expect(await words()).toBe('Green hose');
	});

	it('is not what was deleted, nor a template every notebook begins with', async () => {
		const backup = backUp();
		theirs('note_thread', 't1', { note_id: 'hose', quote: '' });
		theirs('note_comment', 'c1', { note_id: 'hose', thread_id: 't1', body: 'Wrong.' });
		theirs('note_comment', 'c1', { deleted_at: 'today' });
		const template = { name: 'Recipe', body: '## Steps', fields: [], deleted_at: null };
		write('note_template', 'recipe', template, `${++ticks}-0000-server`);
		await pull();
		restore(backup);
		await pull();
		expect(await kept()).toEqual([]);
	});

	it('is found by the first edit that is sent, which goes nowhere before', async () => {
		restore(await newer());
		pushed = [];
		await engine.mutate(ws, 'note', 'hose', { title: 'Red hose' });
		await engine.flush();
		await engine.flush();
		expect(await words()).toBe('At the tap.');
		expect(pushed.map((op) => op.fields)).toEqual([{ title: 'Red hose' }]);
	});

	it('is not put back in pieces by undo', async () => {
		const backup = backUp();
		await engine.mutate(ws, 'note', 'hose', { title: 'Green hose' });
		await engine.flush();
		restore(backup);
		await pull();
		expect(engine.canUndo).toBe(false);
	});

	it('is told from a notebook they were just asked into again', async () => {
		restore(backUp());
		await engine.setNotebooks([]);
		await engine.kept();
		expect(await local.rows.count()).toBeGreaterThan(0);
	});

	it('is told from an ordinary leave: a notebook this person left leaves nothing', async () => {
		await engine.setNotebooks([]);
		expect(await kept()).toEqual([]);
		expect(await local.rows.count()).toBe(0);
	});
});

it('a server that only started again, or is out of reach, is not taken for a restored one', async () => {
	await type('hose', 'At the tap.');
	await engine.flush();
	offline = true;
	await pull();
	offline = false;
	await pull();
	expect(await kept()).toEqual([]);
	expect(said()).toBe('');
	expect(says('hose')).toEqual(['It leaks.', 'At the tap.']);
});

it('a database file put back by hand is told by its lower change number, before anything is sent', async () => {
	const backup = backUp();
	await type('hose', 'At the tap.');
	await engine.flush();
	await pull();
	Object.assign(server, { seq: backup.seq, rows: new Map(backup.rows) });
	await type('hose', 'And the door.');
	await engine.flush();
	await pull();
	expect(says('hose')).toEqual(['It leaks.']);
	expect((await kept()).map(textOf)).toEqual(['At the tap.\n\nAnd the door.']);
});

describe('what was not sent yet', () => {
	it('goes when it builds on what is there, and is kept when it does not', async () => {
		theirs('note', 'paint', { title: 'Paint', subnotebook_id: 'house', sort_key: 'a1' });
		await pull();
		const backup = backUp();
		await type('hose', 'At the tap.');
		await engine.flush();
		await pull();
		offline = true;
		await type('hose', 'And the door.');
		await type('paint', 'White.', typist());
		await engine.mutate(ws, 'note', 'hose', { title: 'Green hose' });
		await engine.mutate(ws, 'note', 'new', {
			title: 'New',
			subnotebook_id: 'house',
			created_by: 'ada',
			sort_key: 'a2',
			deleted_at: null
		});
		offline = false;
		restore(backup);
		await pull();
		expect(says('hose')).toEqual(['It leaks.']);
		expect(says('paint')).toEqual(['White.']);
		expect(server.rows.get('note/hose')?.fields.title).toBe('Green hose');
		expect(server.rows.get('note/new')?.fields.title).toBe('New');
		expect((await kept()).map(textOf)).toEqual(['At the tap.\n\nAnd the door.']);
		expect(await local.outbox.count()).toBe(0);
	});

	it('leaves the names and fields that were sent before it in Recovered text', async () => {
		const field = (name: string) => ({ id: name, name, kind: 'number' });
		theirs('note', 'hose', { aliases: ['Tube'] });
		theirs('note_template', 'form', { name: 'Form', fields: [field('Budget')], sort_key: 'a0' });
		await pull();
		/** Adds to both lists, as the app does. */
		const add = async (name: string, but = '') => {
			const { aliases } = lib().note('hose')!;
			await setAliases(ws, 'hose', [...aliases.filter((n) => n !== but), name]);
			const { fields } = lib().template('form')!;
			// The app says what is in a field in another order than the server.
			const all = [...fields.filter((f) => f.name !== but), field(name)].map(
				({ kind, name, id }) => ({ kind, name, id })
			);
			await engine.mutate(ws, 'note_template', 'form', { fields: all });
		};
		for (const [sent, waits, says] of [
			['Pipe', 'Line', 'Pipe\nPipe'],
			['Spout', 'Drain', 'Spout\nSpout\nPipe\nPipe']
		]) {
			const backup = backUp();
			await add(sent);
			await add(`${sent} taken out`);
			await engine.flush();
			await pull();
			offline = true;
			await add(waits, `${sent} taken out`);
			await add(`${waits} too`);
			offline = false;
			restore(backup);
			await pull();
			// The server's own names are no loss, nor is what goes to it now or was taken out.
			expect(await words()).toBe(says);
			expect(await local.outbox.count()).toBe(0);
		}
	});

	it('goes with the note it is in, begun since, whether or not the backup has all the rest', async () => {
		for (const since of [false, true]) {
			const backup = backUp();
			if (since) theirs('note', 'hose', { title: 'Green hose' });
			await pull();
			offline = true;
			const id = await createNote(ws, { subnotebookId: 'house', title: 'Paint' });
			await type(id, 'White.', typist());
			await engine.flush();
			restore(backup);
			offline = false;
			await pull();
			expect(says(id)).toEqual(['White.']);
			expect(await words()).toBe(since ? 'Green hose' : '');
		}
	});

	it('is kept with a note, a thread or a drawing that is gone', async () => {
		const backup = backUp();
		note('paint', { title: 'Paint' });
		theirs('note_thread', 't1', { note_id: 'hose', quote: '' });
		theirs('note_drawing', 'dr', { note_id: 'hose', name: '' });
		await pull();
		offline = true;
		await engine.mutate(ws, 'note', 'paint', { title: 'White paint' });
		await engine.mutate(ws, 'note_comment', 'c1', {
			note_id: 'hose',
			thread_id: 't1',
			author_id: 'ada',
			body: 'Which tap?',
			deleted_at: null
		});
		await engine.mutate(ws, 'drawing_shape', 's1', {
			note_id: 'hose',
			drawing_id: 'dr',
			kind: 'text',
			text: 'Shed',
			box: {},
			deleted_at: null
		});
		offline = false;
		restore(backup);
		await pull();
		expect(pushed).toEqual([]);
		expect(await local.outbox.count()).toBe(0);
		expect((await kept()).map(textOf).sort()).toEqual(['Shed', 'Which tap?', 'White paint']);
	});

	it('typed while the rest is kept is not lost, and is not waited for', async () => {
		for (let i = 0; i < 400; i++) note(`n${i}`, { title: `Note ${i}` });
		const backup = backUp();
		for (let i = 0; i < 400; i++)
			theirs('note', `n${i}`, { title: `Newer ${i}`, subnotebook_id: 'house' });
		await type('hose', 'At the tap.');
		await engine.flush();
		await pull();
		restore(backup);
		let typed = 0;
		const resets = resetsNow('note:hose');
		let by = me;
		const typing = setInterval(() => {
			// The editor is made again from what the server has.
			if (by === me && resetsNow('note:hose') !== resets) {
				by = typist();
				by.hears(
					lib()
						.noteUpdates('hose')
						.map((r) => String(r.values.data))
				);
			}
			void type('hose', `Letter ${++typed}.`, by);
		}, 3);
		await engine.pull(ws);
		clearInterval(typing);
		const during = typed;
		expect(during).toBeGreaterThan(2);
		await pull();
		const all = await words();
		const there = says('hose');
		for (let i = 1; i <= during; i++)
			expect(all.includes(`Letter ${i}.`) || there.includes(`Letter ${i}.`), `${i}`).toBe(true);
		expect(all).toContain('Newer 399');
	}, 20_000);

	it('still in an editor goes with the rest', async () => {
		const backup = backUp();
		await type('hose', 'At the tap.');
		await engine.flush();
		await pull();
		let waits = true;
		const close = openText({
			save: () => {
				if (waits) void type('hose', 'And the door.');
				waits = false;
			}
		});
		restore(backup);
		await pull();
		close();
		expect((await kept()).map(textOf)).toEqual(['At the tap.\n\nAnd the door.']);
	});
});

describe('what this person may not see any more', () => {
	/** Everything in Recovered text as it is stored, read or not. */
	const stored = async () => {
		const all = await recoveredDB.texts.toArray();
		const typing = all.flatMap((r) => [...r.updates, ...(r.rows ?? [])]).map(atob);
		return JSON.stringify(all) + typing.join();
	};

	it('leaves them only their own words, and no name anyone else gave', async () => {
		theirs('subnotebook', 'attic', { name: 'Attic', sort_key: 'a1' });
		note('box', { title: 'Letters', subnotebook_id: 'attic' });
		const backup = backUp();
		ben = typist();
		benTypes('box', 'From grandmother.');
		await pull();
		const both = typist();
		both.hears([String(server.rows.get(`note_update/bens-${rows}`)!.fields.data)]);
		await type('box', 'In a tin.', both);
		theirs('note_field', 'f1', { note_id: 'box', name: 'Year', kind: 'short_text', value: '1931' });
		await engine.mutate(ws, 'note_field', 'f1', { value: '1932' });
		theirs('note_comment', 'c1', { note_id: 'box', body: 'Burn them.', author_id: 'ben' });
		await engine.flush();
		await pull();
		await type('box', 'Not sent.', both);
		server.hidden.add('attic');
		restore(backup);
		await engine.pull(ws);
		expect(await stored()).not.toMatch(/Letters|Attic|1931|Burn|Year/);
		const all = await kept();
		expect(all.map((r) => [r.name, r.where, r.why])).toEqual([['', '', GONE]]);
		expect(textOf(all[0])).toMatch(/1932/);
		expect(textOf(all[0])).toMatch(/In a tin\.[^]*Not sent\./);
		expect(textOf(all[0])).not.toContain('grandmother');
		await vi.waitFor(() => expect(said()).toContain('What others wrote is left out'));
		expect(lib().note('box')).toBeUndefined();
	});

	it('is judged by what the server says of the note, where it is now', async () => {
		note('gift', { title: 'Gift', subnotebook_id: null, unfiled_by: 'ben' });
		const backup = backUp();
		// Filed for all to see after the backup, and in Ben's Unfiled again.
		theirs('note', 'gift', { subnotebook_id: 'house', unfiled_by: null });
		theirs('note_update', 'g1', { note_id: 'gift', data: ben.types('A watch for Ada.') });
		await pull();
		expect(lib().note('gift')).toBeTruthy();
		server.hidden.add('gift');
		restore(backup);
		await pull();
		expect(await stored()).not.toMatch(/watch|Gift/);
	});

	it('is all of a notebook they are not in', async () => {
		await type('hose', 'At the tap.');
		await engine.flush();
		await pull();
		const backup = backUp();
		server.open = false;
		restore(backup);
		await engine.setNotebooks([]);
		await engine.kept();
		expect(await stored()).not.toMatch(/House|leaks/);
		expect((await kept()).map(textOf)).toEqual(['At the tap.']);
	});

	it('is what belongs to the notebook, for a guest', async () => {
		const backup = backUp();
		theirs('note_template', 'tpl', { name: 'Payroll', body: 'Salary:', fields: [] });
		await pull();
		server.members = false;
		restore(backup);
		await pull();
		expect(await stored()).not.toMatch(/Payroll|Salary/);
	});
});

it('what others deleted before the backup was made is not brought back', async () => {
	note('secret', { title: 'Secret' });
	await pull();
	const copy = lib();
	// Deleted for good while this device was away, then backed up and restored.
	server.rows.delete('note/secret');
	server.seq++;
	restore(backUp());
	await pull();
	expect(copy.note('secret')).toBeUndefined();
	expect(await kept()).toEqual([]);
});

describe('words not sent are not said to others than they were meant for', () => {
	async function andBack(change: () => void | Promise<void>) {
		const backup = backUp();
		await change();
		await pull();
		offline = true;
		await engine.mutate(ws, 'note', 'hose', { title: 'Between us' });
		await type('hose', 'Only for the attic.');
		await engine.mutate(ws, 'note', 'hose', { sort_key: 'b0' });
		offline = false;
		restore(backup);
		await pull();
	}
	const sentWords = () =>
		pushed.filter((op) => op.fields.title === 'Between us' || op.entity === 'note_update');

	it('when the note is in another subnotebook again', async () => {
		theirs('subnotebook', 'attic', { name: 'Attic', sort_key: 'a1', private: true });
		await andBack(() => theirs('note', 'hose', { subnotebook_id: 'attic' }));
		expect(sentWords()).toEqual([]);
		// Its order says nothing.
		expect(server.rows.get('note/hose')?.fields.sort_key).toBe('b0');
		expect(await words()).toMatch(/Between us[^]*Only for the attic\./);
		expect(lib().note('hose')?.title).toBe('hose');
	});

	it('when the subnotebook was made private since', async () => {
		await andBack(() => theirs('subnotebook', 'house', { private: true }));
		expect(sentWords()).toEqual([]);
		expect(await words()).toMatch(/Between us[^]*Only for the attic\./);
	});

	it('and are sent when the note is in their own Unfiled', async () => {
		theirs('note', 'hose', { subnotebook_id: null, unfiled_by: 'ada' });
		await andBack(() => theirs('note', 'hose', { subnotebook_id: 'house', unfiled_by: null }));
		expect(sentWords()).toHaveLength(2);
		expect(await kept()).toEqual([]);
	});

	it('nor is a new note', async () => {
		const backup = backUp();
		theirs('subnotebook', 'house', { private: true });
		await pull();
		offline = true;
		const fields = { title: 'Between us', subnotebook_id: 'house', created_by: 'ada' };
		await engine.mutate(ws, 'note', 'new', { ...fields, sort_key: 'a1', deleted_at: null });
		await type('new', 'Only for the attic.', typist());
		offline = false;
		restore(backup);
		await pull();
		expect(pushed).toEqual([]);
		expect(await words()).toMatch(/Between us[^]*Only for the attic\./);
		expect(await local.outbox.count()).toBe(0);
	});
});

describe('when something is in the way', () => {
	it('with no room for Recovered text the copy stays, nothing is sent, and it is said', async () => {
		restore(await newer());
		const add = vi.spyOn(recoveredDB.texts, 'bulkAdd').mockRejectedValue(new Error('Full.'));
		await engine.mutate(ws, 'note', 'hose', { title: 'Green hose' });
		pushed = [];
		await pull();
		expect(pushed).toEqual([]);
		expect(lib().noteUpdates('hose')).toHaveLength(2);
		expect(engine.state).toBe('waiting');
		expect(engine.notKept).toBe(true);
		expect(said()).toContain('could not be put in Recovered text');
		add.mockRestore();
		await pull();
		expect((await kept()).map(textOf)).toEqual(['At the tap.']);
		expect(engine.notKept).toBe(false);
		expect(server.rows.get('note/hose')?.fields.title).toBe('Green hose');
	});

	it('with no room as a notebook is left, no word is said of a backup there never was', async () => {
		offline = true;
		await engine.mutate(ws, 'note', 'hose', { title: 'Green hose' });
		await engine.flush();
		const add = vi.spyOn(recoveredDB.texts, 'bulkAdd').mockRejectedValue(new Error('Full.'));
		offline = false;
		await engine.setNotebooks([]);
		await engine.kept();
		expect(said()).toContain('a notebook you are no longer in');
		expect(said()).not.toContain('backup');
		expect(await local.outbox.count()).toBe(1);
		add.mockRestore();
	});

	it('with no room for the new copy, what was taken back is never sent', async () => {
		theirs('subnotebook', 'attic', { name: 'Attic', sort_key: 'a1', private: true });
		const backup = backUp();
		theirs('note', 'hose', { subnotebook_id: 'attic' });
		await pull();
		offline = true;
		await engine.mutate(ws, 'note', 'hose', { title: 'Between us' });
		offline = false;
		restore(backup);
		// Others go on, so that its change number says nothing.
		for (let i = 0; i < 5; i++) theirs('note', 'other', { title: `Other ${i}`, sort_key: 'a2' });
		const put = vi.spyOn(local.meta, 'put').mockRejectedValue(new Error('Full.'));
		await pull();
		put.mockRestore();
		await pull();
		await pull();
		expect(pushed).toEqual([]);
		expect(await local.outbox.count()).toBe(0);
		expect((await kept()).map(textOf)).toEqual(['Between us']);
		expect(engine.notKept).toBe(false);
	});

	it('with no room for the new copy, it is kept once though more is written and the app opened again', async () => {
		theirs('subnotebook', 'attic', { name: 'Attic', sort_key: 'a1', private: true });
		const backup = backUp();
		theirs('note', 'hose', { subnotebook_id: 'attic' });
		await pull();
		offline = true;
		await engine.mutate(ws, 'note', 'hose', { title: 'Between us' });
		offline = false;
		restore(backup);
		const put = vi.spyOn(local.meta, 'put').mockRejectedValue(new Error('Full.'));
		await engine.pull(ws);
		await engine.flush();
		expect(await local.outbox.count()).toBe(1);
		put.mockRestore();
		engine.stop();
		await engine.start([ws]);
		await pull();
		expect((await kept()).map(textOf)).toEqual(['Between us']);
		expect(await local.outbox.count()).toBe(0);
	});

	it('going offline halfway leaves everything for the next time', async () => {
		restore(await newer());
		asked = (path) => void (offline = path.endsWith('/held'));
		await engine.pull(ws);
		expect(lib().noteUpdates('hose')).toHaveLength(2);
		expect(engine.state).toBe('offline');
		asked = () => {};
		offline = false;
		await pull();
		expect((await kept()).map(textOf)).toEqual(['At the tap.']);
	});

	it('an edit the server could not read just before does not hide the restore', async () => {
		const backup = await newer();
		await engine.mutate(ws, 'note', 'hose', { sort_key: 'a1' });
		puzzled = true;
		asked = (path) => void (offline = path.endsWith('/bootstrap'));
		await engine.flush();
		expect((await local.meta.get(ws))?.epoch).toBeUndefined();
		puzzled = offline = false;
		asked = () => {};
		engine.stop();
		restore(backup);
		await engine.start([ws]);
		await pull();
		expect((await kept()).map(textOf)).toContain('At the tap.');
	});
});

it('a comment not posted on what is gone is kept, and one on what is there stays', async () => {
	const backup = backUp();
	theirs('note_thread', 't1', { note_id: 'hose', quote: '' });
	await pull();
	keepDraft({ user: 'ada', ws, note: 'hose', on: 'reply:t1' }, 'The one outside.');
	keepDraft({ user: 'ada', ws, note: 'hose', on: 'note' }, 'Still being written.');
	restore(backup);
	await pull();
	expect((await kept()).map((r) => [r.kind, r.why, textOf(r)])).toEqual([
		['comment', MISSING, 'The one outside.']
	]);
	expect(draftsOf('ada').map((d) => d.text)).toEqual(['Still being written.']);
});

it('a file not uploaded yet goes along with the note it was for', async () => {
	const backup = backUp();
	note('paint', { title: 'Paint' });
	await pull();
	const file = { ws, file: '', subnotebook: '', name: 'wall.png', mime: 'image/png' };
	const bytes = new Uint8Array([1, 2, 3]).buffer;
	await local.pictures.put({ ...file, user: 'ada', id: 'p1', note: 'paint', bytes });
	await local.pictures.put({ ...file, user: 'ada', id: 'p2', note: 'hose', bytes });
	// Whoever was signed in here before: it is not Ada's to be given.
	await local.pictures.put({ ...file, user: 'dana', id: 'p3', note: 'paint', bytes });
	restore(backup);
	await pull();
	const all = (await kept()).filter((r) => r.kind === 'file');
	expect(all.map((r) => [r.name, r.file?.name])).toEqual([['wall.png', 'wall.png']]);
	expect([...new Uint8Array(all[0].file!.bytes as ArrayBuffer)]).toEqual([1, 2, 3]);
	expect(await local.pictures.toCollection().primaryKeys()).toEqual(['p2', 'p3']);
});

it('for someone whose copy waits, only what they wrote since the backup is kept', async () => {
	await type('hose', 'Long ago.');
	await engine.flush();
	await pull();
	const backup = backUp();
	// Later than a clock may be off.
	await new Promise((r) => setTimeout(r, 5));
	const from = Date.now() + 2 * 24 * 3600 * 1000;
	backup.from = from;
	await type('hose', 'At the tap.');
	await engine.flush();
	await pull();
	const mine = [...server.rows.values()].filter((r) => r.id.startsWith('mine'));
	const last = mine.at(-1)!;
	const late = `${from}-0000-${engine.device}`;
	const early = `${from - 25 * 3600 * 1000}-0000-${engine.device}`;
	await local.rows.put({
		ws,
		entity: 'dictionary_word',
		id: 'd1',
		values: { word: 'spigot', subnotebook_id: 'house', deleted_at: null },
		clocks: { word: early, subnotebook_id: early, deleted_at: early }
	});
	await local.rows.put({
		ws,
		entity: last.entity,
		id: last.id,
		values: last.fields,
		clocks: Object.fromEntries(Object.keys(last.clocks).map((k) => [k, late]))
	});
	engine.stop();
	restore(backup);
	expect(await keepForLater('ada', server.epoch, engine.device, [])).toBe(true);
	const stored = JSON.stringify(await recoveredDB.texts.toArray());
	expect(stored).not.toContain('House');
	expect((await kept()).map(textOf)).toEqual(['At the tap.']);
});

it('a large notebook is kept without holding up the page', async () => {
	const backup = backUp();
	for (let i = 0; i < 3000; i++) note(`n${i}`, { title: `Note ${i}` });
	await pull();
	restore(backup);
	let turns = 0;
	const other = setInterval(() => turns++, 1);
	await engine.pull(ws);
	clearInterval(other);
	expect(turns).toBeGreaterThan(5);
	expect(await recoveredDB.texts.count()).toBe(3000);
}, 60_000);
