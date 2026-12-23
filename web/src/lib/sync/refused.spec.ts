// Edits the server refuses, through the engine as it runs: a stand-in for the
// server answers each push, and IndexedDB is a stand-in too. What was taken
// back must be in Recovered text, whatever the refusal says.
import 'fake-indexeddb/auto';
import * as Y from 'yjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Op, OpResult } from './replica.svelte';

type Answer = (op: Op) => Partial<OpResult> | null;
let answer: Answer = () => null;
let pushed: Op[] = [];
/** Refuses a push whole, by throwing. */
let whole: (ops: Op[], ws: string) => void = () => {};
/** Whether the server has the device start its copy again. */
let gone = false;

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('../api/client', async (actual) => ({
	...(await actual<typeof import('../api/client')>()),
	call: (p: Promise<unknown>) => p,
	api: {
		GET: async (path: string) => {
			if (path.endsWith('/bootstrap')) return { seq: 0, epoch: 'e', subnotebooks: {}, rows: [] };
			if (gone) throw new ApiError('gone', 'Start again.', 410);
			return { seq: 0, more: false, changes: [] };
		},
		POST: async (
			_: string,
			{ body, params }: { body: { ops: Op[] }; params: { path: { notebookId: string } } }
		) => {
			whole(body.ops, params.path.notebookId);
			pushed.push(...body.ops);
			return {
				results: body.ops.map((op) => {
					const no = answer(op);
					return { opId: op.opId, status: no ? 'rejected' : 'applied', ...no };
				})
			};
		}
	}
}));

const { ApiError } = await import('../api/client');
const { engine } = await import('./engine.svelte');
const { local, wipeLocal } = await import('./db');
const { LiveDoc, toBase64 } = await import('./docs');
const { release, hold } = await import('./held');
const { resetsOf } = await import('./docResets.svelte');
const { recoveredDB, recoveredFor, textOf } = await import('../recovered/store');
const { keepWords } = await import('../recovered/keep');
const { toasts } = await import('../toasts.svelte');
// Loaded before window and document are stood in for: the editor's code looks at them as it loads.
await import('../recovered/notice');
const { createSubnotebook } = await import('./data');
const { createNote, createTemplate, setAliases, setFieldValue, setNoteTitle, updateTemplate } =
	await import('./notes');
const { noteFieldId } = await import('./workedids');

const ws = 'w1';
const refuse = (message?: string, code?: string): Answer => {
	return () => ({ ...(message ? { message } : {}), ...(code ? { code } : {}) });
};

/** A row of typing that adds a paragraph, as an editor sends it. */
function paragraph(words: string): string {
	const doc = new Y.Doc();
	const p = new Y.XmlElement('paragraph');
	const t = new Y.XmlText();
	t.insert(0, words);
	p.insert(0, [t]);
	doc.getXmlFragment('default').push([p]);
	return toBase64(Y.encodeStateAsUpdate(doc));
}
const type = (note: string, words: string, id = crypto.randomUUID()) =>
	engine.mutate(ws, 'note_update', id, {
		note_id: note,
		data: paragraph(words),
		deleted_at: null
	});

/** Sends everything, and waits for what was refused to be read. */
async function send() {
	await engine.flush();
	await vi.waitFor(async () => {
		expect((await recoveredFor('ada')).filter((r) => r.fresh)).toEqual([]);
	});
	return recoveredFor('ada');
}

beforeEach(async () => {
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
	await recoveredDB.texts.clear();
	await wipeLocal();
	answer = () => null;
	pushed = [];
	whole = () => {};
	gone = false;
	toasts.items = [];
	engine.user = 'ada';
	await engine.start([ws]);
	// It looks for something to send as it starts: what is written next is not in that.
	await engine.flush();
});
afterEach(() => {
	engine.stop();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

/** A subnotebook with one note the server has. */
async function saved() {
	const subnotebook = await createSubnotebook(ws, { name: 'House' });
	const note = await createNote(ws, { subnotebookId: subnotebook, title: 'The hose' });
	await type(note, 'It leaks at the tap.');
	await engine.flush();
	expect(await local.outbox.count()).toBe(0);
	return { subnotebook, note };
}

describe('a refused edit', () => {
	it.each([
		['with a code', 'This note is full.', 'doc_full'],
		['with no code', 'Something else.', undefined],
		['with nothing said', undefined, undefined]
	])("to a note's text is recovered, %s", async (_, message, code) => {
		const { note } = await saved();
		answer = refuse(message, code);
		await type(note, 'Ask at the store.');
		const [r, ...rest] = await send();
		expect(rest).toEqual([]);
		expect(r).toMatchObject({
			key: `note:${note}`,
			name: 'The hose',
			where: 'House',
			why: message ?? 'The server gave no reason.',
			parts: [{ label: 'Text', text: 'Ask at the store.' }]
		});
		expect(Date.now() - Date.parse(r.at)).toBeLessThan(60_000);
		// Taken back here, its editor told to build again, and not sent again.
		expect(engine.replica(ws)!.noteUpdates(note)).toHaveLength(1);
		expect(resetsOf(`note:${note}`)).toBeGreaterThan(0);
		expect(await local.outbox.count()).toBe(0);
		await vi.waitFor(() => expect(toasts.items.at(-1)?.message).toContain('Recovered text'));
		expect(toasts.items.at(-1)).toMatchObject({ sticky: true, action: { label: 'Show' } });
	});

	it('to a new subnotebook keeps it, its notes and their text', async () => {
		answer = refuse('No room for another subnotebook.');
		const subnotebook = await createSubnotebook(ws, {
			name: 'Trip',
			description: 'Two weeks in May.'
		});
		const rome = await createNote(ws, { subnotebookId: subnotebook, title: 'Rome' });
		const hotel = await createNote(ws, {
			subnotebookId: subnotebook,
			parentId: rome,
			title: 'Hotel'
		});
		await type(hotel, 'By the river, with a balcony.');
		const all = await send();
		expect(engine.replica(ws)!.subnotebook(subnotebook)).toBeUndefined();
		expect(engine.replica(ws)!.notes(subnotebook)).toEqual([]);
		const by = (key: string) => textOf(all.find((r) => r.key === key)!);
		expect(by(`subnotebook:${subnotebook}`)).toBe('Name:\nTrip\n\nDescription:\nTwo weeks in May.');
		expect(by(`note:${rome}`)).toBe('Rome');
		expect(by(`note:${hotel}`)).toBe('Title:\nHotel\n\nText:\nBy the river, with a balcony.');
		expect(all.find((r) => r.key === `note:${hotel}`)).toMatchObject({
			name: 'Hotel',
			where: 'Trip'
		});
	});

	it('to a quick note is recovered from Unfiled, under its first line while it has no title', async () => {
		answer = refuse('No.');
		const note = await createNote(ws, { subnotebookId: null });
		await engine.mutate(ws, 'note', note, { body: 'Buy a hose\n\nA long one.' });
		const [r, ...rest] = await send();
		expect(rest).toEqual([]);
		expect(r).toMatchObject({ key: `note:${note}`, name: 'Buy a hose', where: 'Unfiled' });
	});

	it('to a title is recovered, and to an order or a place is not', async () => {
		const { note } = await saved();
		answer = refuse('Not now.');
		await setNoteTitle(ws, note, 'Garden hose');
		await engine.mutate(ws, 'note', note, { sort_key: 'zz' });
		await engine.mutate(ws, 'note', note, { subnotebook_id: null, unfiled_by: 'ada' });
		const all = await send();
		expect(all.map(textOf)).toEqual(['Garden hose']);
		expect(engine.replica(ws)!.note(note)?.title).not.toBe('Garden hose');
	});

	it('to a note, its fields, a template or a word is recovered under its name', async () => {
		const { subnotebook } = await saved();
		answer = refuse('No.');
		const template = await createTemplate(ws, 'Appliance');
		const model = { id: 'model', name: 'Model', kind: 'short_text' as const };
		await updateTemplate(ws, template, { fields: [model] });
		const note = await createNote(ws, {
			subnotebookId: subnotebook,
			title: 'Dishwasher',
			template: engine.replica(ws)!.template(template)
		});
		await setAliases(ws, note, ['The machine', 'the old one']);
		await setFieldValue(ws, noteFieldId(note, 'model'), 'QX-40');
		await engine.mutate(ws, 'dictionary_word', 'd1', { user_id: 'ada', word: 'Whirlo' });
		const all = await send();
		const by = (key: string) => textOf(all.find((r) => r.key === key)!);
		expect(all.find((r) => r.key === `note:${note}`)).toMatchObject({
			name: 'Dishwasher',
			where: 'House'
		});
		expect(by(`note:${note}`)).toBe(
			'Title:\nDishwasher\n\nOther names:\nThe machine, the old one\n\nModel:\nQX-40'
		);
		expect(by(`template:${template}`)).toBe('Name:\nAppliance\n\nFields:\nModel');
		expect(by('word:d1')).toBe('Whirlo');
		expect(all).toHaveLength(3);
	});

	it('saved as another row goes without a word, since nothing is lost', async () => {
		await saved();
		answer = refuse('Saved in your own list.', 'placed_elsewhere');
		await engine.mutate(ws, 'dictionary_word', 'd1', { subnotebook_id: 'gone', word: 'Whirlo' });
		expect(await send()).toEqual([]);
		expect(toasts.items).toEqual([]);
		expect(engine.replica(ws)!.get('dictionary_word', 'd1')).toBeUndefined();
		expect(await local.outbox.count()).toBe(0);
	});

	it('survives a reload, signing out and in, and shows only to whoever wrote it', async () => {
		const { note } = await saved();
		answer = refuse('No.');
		await type(note, 'Kept words.');
		await send();
		engine.stop();
		await wipeLocal();
		recoveredDB.close();
		await recoveredDB.open();
		expect((await recoveredFor('ada')).map(textOf)).toEqual(['Kept words.']);
		expect(await recoveredFor('ben')).toEqual([]);
	});

	it('refused twice is kept once', async () => {
		const { note } = await saved();
		answer = refuse('No.');
		await type(note, 'Once.');
		const op = (await local.outbox.toArray())[0];
		await send();
		// The note closed after the text was kept and before the edit was taken back.
		await local.outbox.add({ ws, op: op.op, schema: op.schema });
		expect((await send()).map(textOf)).toEqual(['Once.']);
	});

	it('stays unsent if this device cannot keep its text', async () => {
		const { note } = await saved();
		answer = refuse('No.');
		await type(note, 'Precious.');
		vi.spyOn(recoveredDB.texts, 'bulkAdd').mockRejectedValueOnce(new Error('disk full'));
		await engine.flush();
		expect(await local.outbox.count()).toBe(1);
		expect(engine.replica(ws)!.noteUpdates(note)).toHaveLength(2);
		expect((await send()).map(textOf)).toEqual(['Precious.']);
	});
});

describe('a copy started again while a refusal is on its way', () => {
	it.each([0, 1, 2, 3, 5, 8, 13, 21])('does not bring the edit back (%i steps in)', async (n) => {
		answer = refuse('No.');
		const subnotebook = await createSubnotebook(ws, { name: 'Ghost' });
		gone = true;
		const sent = engine.flush();
		for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
		await Promise.all([sent, engine.pull(ws)]);
		expect(engine.replica(ws)!.subnotebook(subnotebook)).toBeUndefined();
		expect(await local.rows.where('ws').equals(ws).count()).toBe(0);
		expect((await send()).map((r) => r.name)).toEqual(['Ghost']);
	});

	it('keeps an edit made while the copy was read', async () => {
		gone = true;
		const pulling = engine.pull(ws);
		const made: Promise<string>[] = [];
		for (let i = 0; i < 12; i++) {
			made.push(createSubnotebook(ws, { name: `P${i}` }));
			await new Promise((r) => setImmediate(r));
		}
		await Promise.all([pulling, ...made]);
		expect(engine.replica(ws)!.subnotebooks()).toHaveLength(12);
	});
});

describe('typing on after a refusal', () => {
	it('goes with the rest when its editor lets the document go', async () => {
		const { note } = await saved();
		const doc = new LiveDoc(ws, note);
		doc.sync(engine.replica(ws)!.noteUpdates(note));
		const line = (doc.fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText;
		answer = refuse('No.');
		line.insert(line.length, ' Fix');
		await doc.flush();
		await send();
		line.insert(line.length, ' it.');
		doc.discard();
		await vi.waitFor(async () =>
			expect((await recoveredFor('ada')).map(textOf)).toEqual(['It leaks at the tap. Fix it.'])
		);
		// None of it was sent.
		expect(await local.outbox.count()).toBe(0);
	});
});

describe('a notebook the person is no longer in', () => {
	it('leaves what was not sent in Recovered text', async () => {
		const { note } = await saved();
		vi.spyOn(engine, 'flush').mockResolvedValue();
		await type(note, 'Written on the train.');
		await engine.setNotebooks([]);
		vi.mocked(engine.flush).mockRestore();
		const [r] = await send();
		expect(textOf(r)).toBe('Written on the train.');
		expect(r).toMatchObject({ name: 'The hose', why: 'You are no longer in this notebook.' });
		expect(await local.outbox.count()).toBe(0);
	});

	it('does so for edits held from a session that ended', async () => {
		const store = new Map<string, string>();
		vi.stubGlobal('localStorage', {
			getItem: (k: string) => store.get(k) ?? null,
			setItem: (k: string, v: string) => void store.set(k, v),
			removeItem: (k: string) => void store.delete(k)
		});
		const op = (id: string): Op => ({
			opId: id,
			entity: 'note',
			id: 'g',
			hlc: '1797900000000-0000-me',
			fields: { title: `Held ${id}` }
		});
		hold('ada', [
			{ ws, op: op('a'), schema: 1 },
			{ ws: 'gone', op: op('b'), schema: 1 }
		]);
		expect(await release('ada', [ws])).toBe(1);
		expect((await send()).map(textOf)).toEqual(['Held b']);
	});
});

describe('words that lost their place', () => {
	it('are kept once, with where they were', async () => {
		const { note } = await saved();
		const keepOnce = () =>
			keepWords(
				'ada',
				ws,
				note,
				{ id: 'x-1', text: 'Fix it.', why: 'The paragraph was deleted.' },
				engine.replica(ws)
			);
		await keepOnce();
		await keepOnce();
		const all = await recoveredFor('ada');
		expect(all.map(textOf)).toEqual(['Fix it.']);
		expect(all[0]).toMatchObject({ name: 'The hose', where: 'House' });
	});
});

describe('a push refused whole', () => {
	const rename = (note: string, title: string) => setNoteTitle(ws, note, title);
	const title = (note: string) => engine.replica(ws)!.note(note)?.title;

	it('goes in smaller lots until the edit at fault is alone, which is recovered', async () => {
		const { subnotebook, note } = await saved();
		const other = await createNote(ws, { subnotebookId: subnotebook });
		await engine.flush();
		pushed = [];
		whole = (ops) => {
			if (ops.some((op) => op.fields.body === 'Bad'))
				throw new ApiError('invalid', 'The request could not be read.', 400);
		};
		for (let i = 0; i < 9; i++) await rename(note, `Title ${i}`);
		await engine.mutate(ws, 'note', other, { body: 'Bad' });
		for (let i = 0; i < 9; i++) await rename(other, `Other ${i}`);
		const [r, ...rest] = await send();
		expect(rest).toEqual([]);
		expect(textOf(r)).toBe('Bad');
		expect(await local.outbox.count()).toBe(0);
		expect(pushed.at(-1)!.fields.title).toBe('Other 8');
		expect(pushed.map((op) => op.fields.title).filter((t) => t === 'Title 8')).toHaveLength(1);
		expect(engine.state).toBe('synced');
	});

	it('for its size alone is sent in parts', async () => {
		const { note } = await saved();
		whole = (ops) => {
			if (ops.length > 3) throw new ApiError('http_413', 'The server answered 413.', 413);
		};
		pushed = [];
		for (let i = 0; i < 10; i++) await rename(note, `Title ${i}`);
		await engine.flush();
		expect(pushed).toHaveLength(10);
		expect(await recoveredFor('ada')).toEqual([]);
		expect(await local.outbox.count()).toBe(0);
	});

	it.each([
		['whatever is in it', new ApiError('invalid', 'Preston is not itself.', 400)],
		['by an error of the server', new ApiError('internal', 'Preston is not itself.', 500)],
		['by something in between', new ApiError('http_400', 'Preston is not itself.', 400)]
	])('%s stays on the device, says so once, and is sent again', async (_, err) => {
		const { note } = await saved();
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		try {
			whole = () => {
				throw err;
			};
			await rename(note, 'The tap');
			await engine.flush();
			expect(engine.state).toBe('waiting');
			// Once may be a server starting again.
			expect(toasts.items).toEqual([]);
			await engine.flush();
			await engine.flush();
			expect(toasts.items).toHaveLength(1);
			expect(toasts.items[0].message).toContain(
				'Preston is not itself. They are kept on this device'
			);
			expect(await local.outbox.count()).toBe(1);
			expect(title(note)).toBe('The tap');
			expect(await recoveredFor('ada')).toEqual([]);

			// Taken again, the message goes.
			whole = () => {};
			await engine.flush();
			expect(engine.state).toBe('synced');
			expect(toasts.items).toEqual([]);
			expect(await local.outbox.count()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it('is sent again with nobody typing', async () => {
		const { note } = await saved();
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		try {
			whole = () => {
				throw new ApiError('internal', 'Preston is not itself.', 500);
			};
			await rename(note, 'The tap');
			await engine.flush();
			whole = () => {};
			pushed = [];
			vi.advanceTimersByTime(5000);
			for (let i = 0; i < 500 && engine.state !== 'synced'; i++)
				await new Promise((r) => setImmediate(r));
			expect(pushed.map((op) => op.fields.title)).toEqual(['The tap']);
			expect(await local.outbox.count()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it("of one notebook leaves another's edits going", async () => {
		await engine.setNotebooks([ws, 'w2']);
		whole = (_, to) => {
			if (to === ws) throw new ApiError('internal', 'Preston is not itself.', 500);
		};
		await createSubnotebook(ws, { name: 'House' });
		await createSubnotebook('w2', { name: 'Trip' });
		await engine.flush();
		expect(pushed.map((op) => op.fields.name).filter(Boolean)).toEqual(['Trip']);
		const left = await local.outbox.toArray();
		expect(left.length).toBeGreaterThan(0);
		expect(left.every((p) => p.ws === ws)).toBe(true);
		expect(engine.state).toBe('waiting');
	});
});
