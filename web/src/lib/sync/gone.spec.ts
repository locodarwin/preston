// Notes that come into sight, go out of it and move while this device looks on:
// the engine as it runs, with stand-ins for the server and IndexedDB. What was
// written on a note that went, and never sent, is in Recovered text, once.
import 'fake-indexeddb/auto';
import * as Y from 'yjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Entity, Values } from './entities';
import type { Op, OpResult } from './replica.svelte';
import { testStorage } from './testStorage';
import { unfinished } from './journal';

interface Entry {
	seq: number;
	entity: Entity;
	id: string;
	fields: Values;
	clocks: Record<string, string>;
	gone?: true;
}
/** What the server tells, in order; several entries may share a number. */
let log: Entry[] = [];
/** How many numbers it tells of in one answer. */
let stretch = Infinity;
let pulls: number[] = [];
let offline = false;
/** What a push is answered with, by the op; nothing for one that is taken. */
let answer: (op: Op) => Partial<OpResult> | null = () => null;
/** The server works out no ID of these, and refuses one that looks as if it did (ids.IsHashed). */
const notWorkedOut = ({ entity, id }: Op): Partial<OpResult> | null =>
	/^(note_update|note_thread|note_comment)$/.test(entity) && /^.{8}-.{4}-8/.test(id)
		? { message: 'The server could not read it.' }
		: null;
let pushed: Op[] = [];
/** What an answer to a push waits for. */
let hold: Promise<void> | undefined;
/** The server's whole copy, for a device that starts again, and its epoch. */
let copy: { entity: Entity; id: string; fields: Values; clocks: Record<string, string> }[] = [];
let epoch = 'e';
/** What this person may see has changed: the next pull is told to start again. */
let access = false;

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('../api/client', async (actual) => {
	const real = await actual<typeof import('../api/client')>();
	const reach = () => {
		if (offline) throw new real.ApiError('network', 'No network.', 0);
	};
	return {
		...real,
		call: (p: Promise<unknown>) => p,
		api: {
			GET: async (path: string, o: { params: { query?: { after: number; epoch?: string } } }) => {
				reach();
				if (path === '/auth/state') return { epoch };
				const top = Math.max(0, ...log.map((e) => e.seq));
				if (path.endsWith('/bootstrap')) return { seq: top, epoch, subnotebooks: {}, rows: copy };
				const { after, epoch: theirs } = o.params.query!;
				if (access) {
					access = false;
					throw new real.ApiError('gone', 'What you can see changed.', 410);
				}
				if (theirs !== epoch) throw new real.ApiError('gone', 'Start again.', 410);
				pulls.push(after);
				const seq = Math.min(top, after + stretch);
				return {
					seq,
					more: seq < top,
					changes: log.filter((e) => e.seq > after && e.seq <= seq).map(({ ...e }) => e)
				};
			},
			POST: async (path: string, { body }: { body: { ops: Op[] } }) => {
				reach();
				if (path.endsWith('/held'))
					return { notebook: 'open', members: true, behind: false, closed: [] };
				pushed.push(...body.ops);
				await hold;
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

const { engine } = await import('./engine.svelte');
const { leftUnsent, local, wipeLocal } = await import('./db');
const { fromBase64, LiveDoc, toBase64 } = await import('./docs');
const { openText } = await import('./openTexts');
const { createSubnotebook } = await import('./data');
const { createNote, moveNote, setFieldValue, setNoteTitle } = await import('./notes');
const { replyToThread, startThread } = await import('./noteComments');
const { DaySession } = await import('../daily/session.svelte');
const { dailySubnotebookId, dayNoteId } = await import('../daily/ids');
const { noteOfDay } = await import('../daily/where');
const { recoveredDB, recoveredFor, textOf } = await import('../recovered/store');
const { toasts } = await import('../toasts.svelte');
// Loaded before window and document are stood in for: the editor's code looks at them as it loads.
await import('../recovered/notice');

const ws = 'w1';
const WHY = 'This note was moved to a place you can\u2019t see, or deleted for good.';
let clock = 0;
let told: { ids: string[]; from: (string | null)[]; said: boolean }[] = [];
const lib = () => engine.replica(ws)!;

/** The next number of the log, with these entries. */
function tell(...entries: { entity: Entity; id: string; fields?: Values; gone?: true }[]) {
	const seq = Math.max(0, ...log.map((e) => e.seq)) + 1;
	for (const { fields = {}, ...e } of entries) {
		const at = `${String(Date.now() + 1000 + clock++).padStart(13, '0')}-0000-elsewhere`;
		const clocks = Object.fromEntries(Object.keys(fields).map((k) => [k, at]));
		log.push({ seq, fields, clocks, ...e });
	}
}
const leave = (id: string) => tell({ entity: 'note', id, gone: true });
function typed(words: string): string {
	const doc = new Y.Doc();
	const p = new Y.XmlElement('paragraph');
	p.insert(0, [new Y.XmlText(words)]);
	doc.getXmlFragment('default').push([p]);
	return toBase64(Y.encodeStateAsUpdate(doc));
}
/** A note, with every kind of thing on it, as someone else made it. */
const whole = (id: string, more: Values = {}) =>
	[
		{
			entity: 'note' as const,
			id,
			fields: { title: 'Hose', subnotebook_id: 'house', sort_key: 'a0', deleted_at: null, ...more }
		},
		{
			entity: 'note_update' as const,
			id: `${id}-text`,
			fields: { note_id: id, data: typed('It leaks.'), deleted_at: null }
		},
		{
			entity: 'note_field' as const,
			id: `${id}-field`,
			fields: { note_id: id, name: 'Length', kind: 'short_text', value: '', deleted_at: null }
		},
		{
			entity: 'note_attachment' as const,
			id: `${id}-file`,
			fields: { note_id: id, filename: 'hose.png', deleted_at: null }
		}
	] as const;
/** What is in Recovered text, once all that was put there has been read. */
async function kept() {
	await vi.waitFor(async () =>
		expect((await recoveredFor('ada')).filter((r) => r.fresh)).toEqual([])
	);
	return recoveredFor('ada');
}
/** Every row of a note this device holds, here and in IndexedDB. */
async function heldOf(id: string) {
	const is = (r: { id: string; values: Values }) => r.id === id || r.values.note_id === id;
	return [[...lib().rows.values()].filter(is), (await local.rows.toArray()).filter(is)];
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
	log = [];
	copy = [];
	pushed = [];
	pulls = [];
	told = [];
	stretch = Infinity;
	offline = false;
	hold = undefined;
	epoch = 'e';
	access = false;
	answer = () => null;
	toasts.items = [];
	engine.user = 'ada';
	engine.onNotesGone = (_, notes, said) =>
		void told.push({
			ids: notes.map((p) => p.id),
			from: notes.map((p) => p.subnotebookId),
			said
		});
	await engine.start([ws]);
	tell(
		{ entity: 'subnotebook', id: 'house', fields: { name: 'House', sort_key: 'a0' } },
		...whole('hose')
	);
	await engine.pull(ws);
});
afterEach(() => {
	engine.stop();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

it('the history kept of a note goes with it, and not that of another', async () => {
	tell(...whole('rake'));
	await engine.pull(ws);
	const all = async () => (await local.histories.toArray()).map((h) => h.note);
	for (const note of ['hose', 'rake']) await local.histories.put({ ws, note, at: 1, versions: [] });
	leave('hose');
	await engine.pull(ws);
	await vi.waitFor(async () => expect(await all()).toEqual(['rake']));
});

describe('a day whose ID is used up', () => {
	/** The day, begun as the page does, with something written in it. */
	async function writes(day: string, words: string) {
		const s = new DaySession(ws, day, noteOfDay(ws, day).id);
		s.follow();
		const doc = new LiveDoc(ws, s.id);
		doc.sync(lib().noteUpdates(s.id));
		doc.fragment.push([
			(() => {
				const p = new Y.XmlElement('paragraph');
				p.insert(0, [new Y.XmlText(words)]);
				return p;
			})()
		]);
		await doc.close();
		return s.id;
	}
	/** What the server has of a note that it took. */
	const sentTo = (id: string) => {
		const doc = new Y.Doc();
		for (const op of pushed)
			if (op.entity === 'note_update' && op.fields.note_id === id)
				Y.applyUpdate(doc, fromBase64(String(op.fields.data)));
		return doc
			.getXmlFragment('default')
			.toArray()
			.map((p) => (p as Y.XmlElement).toArray().join(''));
	};
	/** Refuses what is made under these, as the server does. */
	const refuse =
		(...used: string[]) =>
		(op: Op) => {
			if (used.includes(op.id) && ('day' in op.fields || 'name' in op.fields))
				return { code: 'id_used_up', message: 'Used up.' };
			const on = String(op.fields.note_id ?? '');
			return used.includes(op.id) || used.includes(on) || op.id.startsWith(`${used[0]}`)
				? { code: 'not_allowed', message: 'Gone.' }
				: null;
		};

	it('goes on in the next, with all that was written, and says so', async () => {
		const day = '2026-11-01';
		const [one, two] = [1, 2].map((n) => dayNoteId(ws, 'ada', day, n));
		answer = refuse(one);
		offline = true;
		expect(await writes(day, 'Snow all day.')).toBe(one);
		await setNoteTitle(ws, one, 'First snow');
		offline = false;
		await engine.flush();
		await engine.flush();
		expect(noteOfDay(ws, day)).toMatchObject({ id: two, note: { title: 'First snow', day } });
		expect(sentTo(two)).toEqual(['Snow all day.']);
		expect(await heldOf(one)).toEqual([[], []]);
		expect(await local.outbox.count()).toBe(0);
		expect(await kept()).toEqual([]);
		expect(toasts.items.map((t) => t.message).join()).toContain('what you wrote is in a new one');
		// Nobody shows it as gone: the page goes on with the other.
		expect(told).toEqual([]);
	});

	it('takes its comments, its pictures and the notes under it along', async () => {
		const day = '2026-11-06';
		const [one, two] = [1, 2].map((n) => dayNoteId(ws, 'ada', day, n));
		answer = refuse(one);
		offline = true;
		await writes(day, 'Ice on the pond.');
		const thread = await startThread(ws, one, 'ada', { anchor: 'x', quote: 'pond' }, 'How thick?');
		await replyToThread(ws, one, thread, 'ada', 'Two inches.');
		const under = await createNote(ws, {
			parentId: one,
			subnotebookId: lib().note(one)!.subnotebookId!
		});
		await local.pictures.put({ id: 'pic', user: 'ada', ws, note: one, name: 'ice.png' } as never);
		offline = false;
		await engine.flush();
		await engine.flush();
		const comments = [...lib().rows.values()].filter((r) => r.entity === 'note_comment');
		expect(comments.map((r) => r.values.body).sort()).toEqual(['How thick?', 'Two inches.']);
		const [its] = [...lib().rows.values()].filter((r) => r.entity === 'note_thread');
		expect(its.values).toMatchObject({ note_id: two, quote: 'pond' });
		for (const { values } of comments)
			expect(values).toMatchObject({ note_id: two, thread_id: its.id });
		expect(lib().note(under)?.parentId).toBe(two);
		await vi.waitFor(async () => expect((await local.pictures.get('pic'))?.note).toBe(two));
		expect(await kept()).toEqual([]);
		expect(await local.outbox.count()).toBe(0);
		await local.pictures.clear();
	});

	it('goes on in the one after that when the next is used up too', async () => {
		const day = '2026-11-02';
		const ids = [1, 2, 3].map((n) => dayNoteId(ws, 'ada', day, n));
		answer = refuse(ids[0], ids[1]);
		await writes(day, 'Rain.');
		await engine.flush();
		await engine.flush();
		await engine.flush();
		expect(noteOfDay(ws, day)).toMatchObject({ id: ids[2], note: { day } });
		expect(sentTo(ids[2])).toEqual(['Rain.']);
		expect(await kept()).toEqual([]);
	});

	it('has the next subnotebook too, with every day that was written for the one before', async () => {
		const [one, two] = [1, 2].map((n) => dailySubnotebookId(ws, 'ada', n));
		answer = refuse(one);
		offline = true;
		const days = [await writes('2026-11-03', 'One.'), await writes('2026-11-04', 'Two.')];
		offline = false;
		await engine.flush();
		await engine.flush();
		expect(lib().anySubnotebook(one)).toBeUndefined();
		expect(lib().anySubnotebook(two)?.name).toBe('Daily notes');
		for (const id of days) expect(lib().note(id)?.subnotebookId).toBe(two);
		const last = pushed.filter((op) => op.id === days[1] && 'subnotebook_id' in op.fields).at(-1);
		expect(last?.fields.subnotebook_id).toBe(two);
		expect(await kept()).toEqual([]);
		expect(await local.outbox.count()).toBe(0);
	});

	it('takes the next once its note has gone, with the old rows and never without a word not sent', async () => {
		const day = '2026-11-05';
		const id = await writes(day, 'Fog.');
		await engine.flush();
		offline = true;
		await setNoteTitle(ws, id, 'Not sent');
		offline = false;
		leave(id);
		await engine.pull(ws);
		expect(await heldOf(id)).toEqual([[], []]);
		expect((await kept()).map(textOf)).toEqual(['Not sent']);
		expect(noteOfDay(ws, day)).toMatchObject({ id: dayNoteId(ws, 'ada', day, 2), note: undefined });
		expect(await writes(day, 'Again.')).toBe(dayNoteId(ws, 'ada', day, 2));
	});
});

describe('a note that goes out of sight', () => {
	it('leaves with all that was on it, and whoever shows it hears where it was', async () => {
		expect((await heldOf('hose')).map((l) => l.length)).toEqual([4, 4]);
		leave('hose');
		await engine.pull(ws);
		expect(await heldOf('hose')).toEqual([[], []]);
		expect(lib().notes('house')).toEqual([]);
		expect(told).toEqual([{ ids: ['hose'], from: ['house'], said: false }]);
		expect(await kept()).toEqual([]);
		// Not after the app is opened again, either.
		engine.stop();
		await engine.start([ws]);
		expect(lib().note('hose')).toBeUndefined();
		expect((await local.meta.get(ws))?.seq).toBe(2);
	});

	it('leaves the notes under it, each of which is told of by itself', async () => {
		tell({
			entity: 'note',
			id: 'tap',
			fields: {
				title: 'Tap',
				subnotebook_id: 'house',
				parent_id: 'hose',
				sort_key: 'a0',
				deleted_at: null
			}
		});
		leave('hose');
		await engine.pull(ws);
		expect(lib().note('tap')?.parentId).toBe('hose');
		expect(lib().notes('house')).toHaveLength(1);
		leave('tap');
		await engine.pull(ws);
		expect(lib().notes('house')).toEqual([]);
	});

	it('is nothing to a device that never had it', async () => {
		leave('somewhere');
		await engine.pull(ws);
		expect(told).toEqual([]);
		expect(toasts.items).toEqual([]);
	});

	it('leaves edits not sent yet in Recovered text, and none in the outbox', async () => {
		offline = true;
		await setNoteTitle(ws, 'hose', 'Green hose');
		// A row there already: the edit itself does not say which note it is on.
		await setFieldValue(ws, 'hose-field', 'Twenty feet');
		await setNoteTitle(ws, await createNote(ws, { subnotebookId: 'house' }), 'Paint');
		expect(await local.outbox.count()).toBeGreaterThan(2);
		offline = false;
		leave('hose');
		await engine.pull(ws);
		const all = await kept();
		expect(all).toHaveLength(1);
		expect(all[0]).toMatchObject({ key: 'note:hose', where: 'House', why: WHY });
		expect(textOf(all[0])).toBe('Title:\nGreen hose\n\nLength:\nTwenty feet');
		expect((await local.outbox.toArray()).some(({ op }) => op.id.startsWith('hose'))).toBe(false);
		expect(told).toEqual([{ ids: ['hose'], from: ['house'], said: true }]);
		await engine.flush();
		expect(pushed.some((op) => op.id.startsWith('hose'))).toBe(false);
		expect(await kept()).toHaveLength(1);
	});

	it('leaves what was typed a moment ago in an open editor and in a field', async () => {
		const doc = new LiveDoc(ws, 'hose');
		doc.sync(lib().noteUpdates('hose'));
		const shut = [
			openText({ save: () => void doc.flush() }),
			openText({
				leaving: true,
				save: () => {
					if (lib().note('hose') && lib().note('hose')!.title !== 'Blue hose')
						void setNoteTitle(ws, 'hose', 'Blue hose');
				}
			})
		];
		const text = (doc.fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText;
		text.insert(text.length, ' Ask Sam.');
		leave('hose');
		await engine.pull(ws);
		for (const f of shut) f();
		const all = await kept();
		expect(all).toHaveLength(1);
		expect(textOf(all[0])).toBe('Title:\nBlue hose\n\nText:\nIt leaks. Ask Sam.');
		expect(await local.outbox.count()).toBe(0);
		// Letting go of the editor afterward puts nothing back and sends nothing.
		await doc.close();
		await engine.flush();
		expect(pushed).toEqual([]);
		expect(await heldOf('hose')).toEqual([[], []]);
		expect(await kept()).toHaveLength(1);
	});

	it('leaves an edit made just after it went in Recovered text too', async () => {
		leave('hose');
		await engine.pull(ws);
		await setNoteTitle(ws, 'hose', 'Too late');
		expect((await kept()).map(textOf)).toEqual(['Too late']);
		expect(lib().note('hose')).toBeUndefined();
		expect(await local.outbox.count()).toBe(0);
	});

	it('has what was refused kept once, when the refusal comes first', async () => {
		answer = (op) => (op.id === 'hose' ? { code: 'not_allowed', message: 'No.' } : null);
		await setNoteTitle(ws, 'hose', 'Green hose');
		await engine.flush();
		expect((await kept()).map(textOf)).toEqual(['Green hose']);
		leave('hose');
		await engine.pull(ws);
		expect((await kept()).map(textOf)).toEqual(['Green hose']);
	});

	it('has it kept once, when the refusal comes after or in between', async () => {
		let pulling: Promise<void> | undefined;
		answer = (op) => {
			if (op.id !== 'hose') return null;
			leave('hose');
			pulling = engine.pull(ws);
			return { code: 'not_allowed', message: 'No.' };
		};
		await setNoteTitle(ws, 'hose', 'Green hose');
		await engine.flush();
		await pulling;
		expect((await kept()).map(textOf)).toEqual(['Green hose']);
		expect(await local.outbox.count()).toBe(0);
		expect(await heldOf('hose')).toEqual([[], []]);
		// And is told of once.
		await vi.waitFor(() => expect(toasts.items.length).toBeGreaterThan(0));
		expect(toasts.items).toHaveLength(1);
	});

	it('is told of once when the push was on its way as the note went', async () => {
		let answered = () => {};
		hold = new Promise((r) => (answered = r));
		answer = (op) => (op.id === 'hose' ? { code: 'not_allowed', message: 'No.' } : null);
		await setNoteTitle(ws, 'hose', 'Green hose');
		const pushing = engine.flush();
		await vi.waitFor(() => expect(pushed).toHaveLength(1));
		leave('hose');
		await engine.pull(ws);
		answered();
		await pushing;
		expect((await kept()).map(textOf)).toEqual(['Green hose']);
		await vi.waitFor(() => expect(toasts.items.length).toBeGreaterThan(0));
		await new Promise((r) => setTimeout(r, 20));
		expect(toasts.items.map((t) => t.message)).toEqual([expect.stringContaining('Recovered text')]);
	});

	it('goes whole when an edit of it is refused and it is not there', async () => {
		answer = (op) => (op.id === 'hose' ? { code: 'not_allowed', message: 'It is gone.' } : null);
		await setNoteTitle(ws, 'hose', 'Green hose');
		await engine.flush();
		expect(await heldOf('hose')).toEqual([[], []]);
		expect((await kept()).map(textOf)).toEqual(['Green hose']);
		expect(told).toEqual([{ ids: ['hose'], from: ['house'], said: true }]);
		expect(await local.outbox.count()).toBe(0);
	});

	it('leaves an edit refused for want of leave where it was, when the note is there', async () => {
		answer = (op) =>
			op.id === 'hose'
				? {
						code: 'not_allowed',
						message: 'No.',
						row: { entity: 'note', id: 'hose', fields: { title: 'Hose' }, clocks: { title: 'z' } }
					}
				: null;
		await setNoteTitle(ws, 'hose', 'Green hose');
		await engine.flush();
		expect(lib().note('hose')).toMatchObject({ title: 'Hose', subnotebookId: 'house' });
		expect(told).toEqual([]);
	});

	it('takes a row on a note with it, and not its note, when only that is not there', async () => {
		answer = (op) => (op.id === 'hose-field' ? { code: 'not_allowed', message: 'No.' } : null);
		await setFieldValue(ws, 'hose-field', 'Twenty feet');
		await engine.flush();
		expect(lib().noteFields('hose')).toEqual([]);
		expect(await local.rows.get([ws, 'note_field', 'hose-field'])).toBeUndefined();
		expect(lib().note('hose')?.title).toBe('Hose');
		expect((await kept()).map(textOf)).toEqual(['Twenty feet']);
	});

	it('is no longer in what can be undone, and the rest is', async () => {
		await setNoteTitle(ws, 'hose', 'Green hose');
		const paint = await createNote(ws, { subnotebookId: 'house', title: 'Paint' });
		await setNoteTitle(ws, paint, 'White paint');
		await setFieldValue(ws, 'hose-field', 'Long');
		await engine.flush();
		leave('hose');
		await engine.pull(ws);
		expect(await engine.undo()).toBe(true);
		expect(lib().note(paint)?.title).toBe('Paint');
		expect(await engine.undo()).toBe(true);
		expect(lib().note(paint)?.deletedAt).toBeTruthy();
		expect(await engine.undo()).toBe(false);
	});

	it('goes the same way when the whole copy is read again', async () => {
		offline = true;
		await setNoteTitle(ws, 'hose', 'Green hose');
		const mine = await createNote(ws, { subnotebookId: null, title: 'Mine' });
		offline = false;
		copy = [
			{ entity: 'subnotebook', id: 'house', fields: { name: 'House', sort_key: 'a0' }, clocks: {} }
		];
		access = true;
		await engine.pull(ws);
		expect(lib().note('hose')).toBeUndefined();
		// What was made here and never sent is not gone: the server has not had it.
		expect(lib().note(mine)?.title).toBe('Mine');
		expect(told[0]?.ids).toEqual(['hose']);
		expect((await kept()).filter((r) => r.why === WHY).map(textOf)).toEqual(['Green hose']);
	});

	it('leaves a note begun just as the whole copy is asked for', async () => {
		// Made while the device reads what it has not sent: that answer lacks it.
		let mine: Promise<string> | undefined;
		const where = local.outbox.where.bind(local.outbox);
		const reads = vi.spyOn(local.outbox, 'where').mockImplementationOnce(((by: string) => {
			const list = where(by);
			queueMicrotask(() => (mine = createNote(ws, { subnotebookId: null, title: 'Just begun' })));
			return list;
		}) as never);
		copy = [...lib().rows.values()].map((r) => ({
			entity: r.entity,
			id: r.id,
			fields: { ...r.values },
			clocks: { ...r.clocks }
		}));
		access = true;
		await engine.pull(ws);
		reads.mockRestore();
		expect(mine).toBeDefined();
		expect(lib().note(await mine!)?.title).toBe('Just begun');
		expect(told).toEqual([]);
		expect(await kept()).toEqual([]);
	});

	it('takes the files kept of it from the device', async () => {
		const held = new Map(
			['hose-file', 'other-file'].map((id) => {
				const url = `http://localhost/api/v1/notebooks/${ws}/attachments/${id}/file`;
				return [url, { url }];
			})
		);
		vi.stubGlobal('caches', {
			has: async () => true,
			open: async () => ({
				keys: async () => [...held.values()],
				delete: async (key: { url: string }) => held.delete(key.url)
			})
		});
		leave('hose');
		await engine.pull(ws);
		await vi.waitFor(() => expect(held.size).toBe(1));
		expect([...held.keys()][0]).toContain('other-file');
	});

	it('takes the files that are out of sight when the whole copy is read again', async () => {
		const at = (kind: string, id: string) =>
			`http://localhost/api/v1/notebooks/${ws}/${kind}/${id}/file`;
		const [seen, hidden] = [at('file-versions', 'v1'), at('file-versions', 'v2')];
		const held = new Set([seen, hidden, at('attachments', 'hose-file')]);
		vi.stubGlobal('caches', {
			has: async () => true,
			open: async () => ({
				keys: async () => [...held].map((url) => ({ url })),
				delete: async (key: { url: string }) => held.delete(key.url)
			})
		});
		copy = [{ entity: 'file_version', id: 'v1', fields: { file_id: 'f' }, clocks: {} }];
		access = true;
		await engine.pull(ws);
		await vi.waitFor(() => expect([...held]).toEqual([seen]));
	});
});

describe('a note that comes into sight', () => {
	it('arrives whole over what was left of it here', async () => {
		leave('hose');
		await engine.pull(ws);
		tell(...whole('hose', { title: 'Hose again' }));
		await engine.pull(ws);
		expect(lib().note('hose')?.title).toBe('Hose again');
		expect(lib().noteUpdates('hose')).toHaveLength(1);
		expect(lib().noteFields('hose')).toHaveLength(1);
		// It can be written on again.
		await setNoteTitle(ws, 'hose', 'Mine now');
		expect(lib().note('hose')?.title).toBe('Mine now');
		expect(await kept()).toEqual([]);
	});

	it('goes and comes back within one answer, in the order told', async () => {
		leave('hose');
		tell(...whole('hose', { title: 'Back' }));
		leave('hose');
		tell(...whole('hose', { title: 'Back again' }));
		await engine.pull(ws);
		expect(lib().note('hose')?.title).toBe('Back again');
		expect((await heldOf('hose')).map((l) => l.length)).toEqual([4, 4]);
	});

	it('is in the place it was moved to', async () => {
		tell({ entity: 'note', id: 'hose', fields: { subnotebook_id: null, unfiled_by: 'ada' } });
		await engine.pull(ws);
		expect(
			lib()
				.unfiled()
				.map((p) => p.id)
		).toEqual(['hose']);
		expect(lib().notes('house')).toEqual([]);
	});
});

describe('an answer that is not all of it', () => {
	it('is followed until there is no more, each kept with the number it goes to', async () => {
		for (let i = 0; i < 7; i++) tell(...whole(`n${i}`));
		stretch = 2;
		pulls = [];
		await engine.pull(ws);
		expect(pulls).toEqual([1, 3, 5, 7]);
		expect(lib().notes('house')).toHaveLength(8);
		expect((await local.meta.get(ws))?.seq).toBe(8);
	});

	it('goes on from where it got to when the network goes in between', async () => {
		for (let i = 0; i < 4; i++) tell(...whole(`n${i}`));
		stretch = 2;
		const real = local.meta.put.bind(local.meta);
		vi.spyOn(local.meta, 'put').mockImplementation(((row: never) => {
			offline = true;
			return real(row);
		}) as never);
		await engine.pull(ws);
		expect(lib().notes('house')).toHaveLength(3);
		expect((await local.meta.get(ws))?.seq).toBe(3);
		offline = false;
		vi.mocked(local.meta.put).mockRestore();
		pulls = [];
		await engine.pull(ws);
		expect(pulls[0]).toBe(3);
		expect(lib().notes('house')).toHaveLength(5);
	});
});

describe('a device that could not write for a moment', () => {
	const full = () => Promise.reject(new Error('No room.')) as never;
	/** What the app has once it is closed and opened again, with no server to ask. */
	async function reopened() {
		offline = true;
		engine.stop();
		await engine.start([ws]);
		return lib();
	}
	const tap = () =>
		tell({ entity: 'note', id: 'tap', fields: { title: 'Tap', subnotebook_id: 'house' } });

	it('writes what came then with what comes next, before it says it has it', async () => {
		tell(...whole('paint', { title: 'Paint' }));
		vi.spyOn(local.rows, 'bulkPut').mockImplementationOnce(full);
		await engine.pull(ws);
		expect(lib().note('paint')?.title).toBe('Paint');
		expect((await local.meta.get(ws))?.seq).toBe(1);
		tap();
		await engine.pull(ws);
		expect((await local.meta.get(ws))?.seq).toBe(3);
		expect((await heldOf('paint')).map((l) => l.length)).toEqual([4, 4]);
		const later = await reopened();
		expect(later.note('paint')?.title).toBe('Paint');
		expect(later.note('tap')?.title).toBe('Tap');
	});

	it('writes it when the next pull is on its way already', async () => {
		tell(...whole('paint', { title: 'Paint' }));
		vi.spyOn(local.rows, 'bulkPut').mockImplementationOnce(full);
		await Promise.all([engine.pull(ws), engine.pull(ws)]);
		expect((await local.meta.get(ws))?.seq).toBe(2);
		expect((await reopened()).note('paint')?.title).toBe('Paint');
	});

	it('tries again by itself', async () => {
		tell(...whole('paint', { title: 'Paint' }));
		vi.spyOn(local.rows, 'bulkPut').mockImplementationOnce(full);
		await engine.pull(ws);
		// It is no lack of a connection.
		expect(engine.state).not.toBe('offline');
		await vi.waitFor(async () => expect((await local.meta.get(ws))?.seq).toBe(2), 3000);
		expect((await heldOf('paint')).map((l) => l.length)).toEqual([4, 4]);
	});

	it('writes it as it is by then', async () => {
		tell(...whole('paint', { title: 'Paint' }));
		vi.spyOn(local.rows, 'bulkPut').mockImplementationOnce(full);
		await engine.pull(ws);
		offline = true;
		await new Promise((r) => setTimeout(r, 1001)); // Past the clock of what came.
		await setNoteTitle(ws, 'paint', 'White paint');
		offline = false;
		tap();
		await engine.pull(ws);
		expect((await local.rows.get([ws, 'note', 'paint']))?.values.title).toBe('White paint');
	});

	it('takes out the rows of a document that were merged away', async () => {
		tell({ entity: 'note_update', id: 'hose-text', fields: { deleted_at: 'now' } });
		vi.spyOn(local.rows, 'bulkDelete').mockImplementationOnce(full);
		await engine.pull(ws);
		tap();
		await engine.pull(ws);
		expect(await local.rows.get([ws, 'note_update', 'hose-text'])).toBeUndefined();
	});

	it('lets go of a note that went, and of what was kept of it, once', async () => {
		offline = true;
		await setNoteTitle(ws, 'hose', 'Green hose');
		await setFieldValue(ws, 'hose-field', 'Twenty feet');
		offline = false;
		leave('hose');
		const files = new Set<string>();
		vi.stubGlobal('caches', {
			has: async () => true,
			open: async () => ({
				keys: async () => [
					{ url: `http://localhost/api/v1/notebooks/${ws}/attachments/hose-file/file` }
				],
				delete: async (key: { url: string }) => files.add(key.url)
			})
		});
		vi.spyOn(local.meta, 'put').mockImplementationOnce(full);
		await engine.pull(ws);
		expect(lib().note('hose')).toBeUndefined();
		// What is in Recovered text is not sent as well, nor counted as waiting.
		await engine.flush();
		expect(pushed).toEqual([]);
		expect(engine.pending).toBe(0);
		tap();
		await engine.pull(ws);
		expect(await heldOf('hose')).toEqual([[], []]);
		expect(await local.outbox.count()).toBe(0);
		await vi.waitFor(() => expect(files.size).toBe(1));
		expect((await reopened()).note('hose')).toBeUndefined();
		expect((await kept()).map(textOf)).toEqual(['Title:\nGreen hose\n\nLength:\nTwenty feet']);
		expect(told).toEqual([{ ids: ['hose'], from: ['house'], said: true }]);
	});

	it('does not send what was kept of a note that comes back meanwhile', async () => {
		offline = true;
		await setNoteTitle(ws, 'hose', 'Green hose');
		await setFieldValue(ws, 'hose-field', 'Twenty feet');
		offline = false;
		leave('hose');
		vi.spyOn(local.meta, 'put').mockImplementationOnce(full);
		await engine.pull(ws);
		tell(...whole('hose', { title: 'Hose again' }));
		await engine.pull(ws);
		await engine.flush();
		expect(pushed).toEqual([]);
		expect(await local.outbox.count()).toBe(0);
		expect((await reopened()).note('hose')?.title).toBe('Hose again');
		expect(lib().noteFields('hose')[0].value).toBe('');
		expect(await kept()).toHaveLength(1);
	});

	it('lets go of a note that an edit was refused for, and says where the words are', async () => {
		answer = (op) => (op.id === 'hose' ? { code: 'not_allowed', message: 'It is gone.' } : null);
		await setNoteTitle(ws, 'hose', 'Green hose');
		await engine.unsent();
		// The first is of the edits that are about to be sent, the next of what came of them.
		const real = local.transaction.bind(local) as (...args: unknown[]) => never;
		vi.spyOn(local, 'transaction')
			.mockImplementationOnce((...args: unknown[]) => real(...args))
			.mockImplementationOnce(full);
		await engine.flush();
		expect(await local.outbox.count()).toBe(1);
		await engine.flush();
		expect(await heldOf('hose')).toEqual([[], []]);
		expect(await local.outbox.count()).toBe(0);
		expect((await kept()).map(textOf)).toEqual(['Green hose']);
		await vi.waitFor(() =>
			expect(toasts.items.map((t) => t.message)).toEqual([
				expect.stringContaining('kept in Recovered text')
			])
		);
	});

	it('says where the words of a refused edit are when the note is there still', async () => {
		answer = (op) =>
			op.id === 'hose'
				? {
						code: 'note_locked',
						message: 'It is locked.',
						row: { entity: 'note', id: 'hose', fields: { title: 'Hose' }, clocks: { title: 'z' } }
					}
				: null;
		await setNoteTitle(ws, 'hose', 'Green hose');
		await engine.unsent();
		vi.spyOn(local, 'transaction').mockImplementationOnce(full);
		await engine.flush();
		await engine.flush();
		expect((await local.rows.get([ws, 'note', 'hose']))?.values.title).toBe('Hose');
		expect((await kept()).map(textOf)).toEqual(['Green hose']);
		await vi.waitFor(() =>
			expect(toasts.items.map((t) => t.message)).toContainEqual(
				expect.stringMatching(/locked.*kept in Recovered text/)
			)
		);
	});

	it('does not bring back a note that went as the whole copy was read', async () => {
		offline = true;
		await setNoteTitle(ws, 'hose', 'Green hose');
		await setFieldValue(ws, 'hose-field', 'Twenty feet');
		offline = false;
		copy = [
			{
				entity: 'subnotebook',
				id: 'house',
				fields: { name: 'House', sort_key: 'a0' },
				clocks: { name: '1', sort_key: '1' }
			}
		];
		access = true;
		vi.spyOn(local.meta, 'put').mockImplementationOnce(full);
		await engine.pull(ws);
		expect(lib().note('hose')).toBeUndefined();
		access = true;
		await engine.pull(ws);
		expect(lib().note('hose')).toBeUndefined();
		expect(await heldOf('hose')).toEqual([[], []]);
		expect(await local.outbox.count()).toBe(0);
		await engine.flush();
		expect(pushed).toEqual([]);
		expect(await kept()).toHaveLength(1);
	});

	describe('an edit made then', () => {
		const words = () => {
			const other = new Y.Doc();
			const updates = [
				lib().get('note_update', 'hose-text')!.values.data,
				...pushed.map((o) => o.fields.data)
			];
			for (const data of updates) if (data) Y.applyUpdate(other, fromBase64(String(data)));
			return other.getXmlFragment('default').toString();
		};
		/** How often IndexedDB says no, from here on. */
		function fail(times: number) {
			if (vi.isMockFunction(local.transaction)) vi.mocked(local.transaction).mockRestore();
			const real = local.transaction.bind(local) as (...a: unknown[]) => unknown;
			vi.spyOn(local, 'transaction').mockImplementation(((...a: unknown[]) =>
				times-- > 0 ? full() : real(...a)) as never);
		}
		beforeEach(() => {
			const kept = new Map<string, string>();
			vi.stubGlobal('localStorage', testStorage(kept));
		});

		it('is said to wait while it does, and is written and sent soon, before later ones', async () => {
			offline = true;
			fail(2);
			await setNoteTitle(ws, 'hose', 'Green hose');
			await engine.unsent();
			expect(engine.pending).toBe(1);
			offline = false;
			expect(['waiting', 'offline']).toContain(engine.state);
			offline = true;
			// This one fails as well, and waits behind it.
			await setFieldValue(ws, 'hose-field', 'Twenty feet');
			expect((await engine.unsent()).map((p) => p.op.fields)).toEqual([
				{ title: 'Green hose' },
				{ value: 'Twenty feet' }
			]);
			await vi.waitFor(async () => expect(await local.outbox.count()).toBe(2), 3000);
			expect(unfinished()).toEqual([]);
			offline = false;
			await engine.flush();
			expect(pushed.map((o) => o.fields)).toEqual([
				{ title: 'Green hose' },
				{ value: 'Twenty feet' }
			]);
			expect([engine.state, engine.pending]).toEqual(['synced', 0]);
			expect((await reopened()).note('hose')?.title).toBe('Green hose');
		});

		it('is there at the next start, though it can’t be written then either', async () => {
			fail(1);
			offline = true;
			await setNoteTitle(ws, 'hose', 'Green hose');
			await engine.unsent();
			engine.stop();
			fail(1);
			await engine.start([ws]);
			expect(lib().note('hose')?.title).toBe('Green hose');
			expect(engine.pending).toBe(1);
			expect(await local.outbox.count()).toBe(0);
			await vi.waitFor(async () => expect(await local.outbox.count()).toBe(1), 3000);
			expect((await reopened()).note('hose')?.title).toBe('Green hose');
		});

		it('takes nothing typed after it along', async () => {
			const doc = new LiveDoc(ws, 'hose');
			doc.sync(lib().noteUpdates('hose'));
			const t = (doc.fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText;
			// What is typed next is in the outbox first, if nothing sees to the order.
			fail(1);
			for (const more of [' AAAA', ' BBBB', ' CCCC']) {
				t.insert(t.length, more);
				await doc.flush();
			}
			await vi.waitFor(() => expect(words()).toContain('It leaks. AAAA BBBB CCCC'), 3000);
			await doc.close();
		});

		it('reaches the server while nothing can be written here, once', async () => {
			fail(Infinity);
			await setNoteTitle(ws, 'hose', 'Green hose');
			await setFieldValue(ws, 'hose-field', 'Twenty feet');
			await vi.waitFor(() => expect(pushed).toHaveLength(2), 3000);
			await vi.waitFor(() => expect([engine.state, engine.pending]).toEqual(['synced', 0]));
			vi.mocked(local.transaction).mockRestore();
			await setNoteTitle(ws, 'hose', 'Blue hose');
			await vi.waitFor(() => expect(pushed).toHaveLength(3), 3000);
			await engine.flush();
			expect(await local.outbox.count()).toBe(0);
			expect(unfinished()).toEqual([]);
			const later = await reopened();
			expect(later.note('hose')?.title).toBe('Blue hose');
			expect(later.noteFields('hose')[0].value).toBe('Twenty feet');
			expect(pushed).toHaveLength(3);
		});

		it('goes to Recovered text when it is refused, and is not written after that', async () => {
			answer = () => ({
				code: 'note_locked',
				message: 'It is locked.',
				row: { entity: 'note', id: 'hose', fields: { title: 'Hose' }, clocks: { title: 'z' } }
			});
			fail(Infinity);
			await setNoteTitle(ws, 'hose', 'Green hose');
			await vi.waitFor(() => expect(lib().note('hose')?.title).toBe('Hose'), 3000);
			vi.mocked(local.transaction).mockRestore();
			await engine.flush();
			expect(unfinished()).toEqual([]);
			expect((await kept()).map(textOf)).toEqual(['Green hose']);
			expect(await local.outbox.count()).toBe(0);
			expect((await reopened()).note('hose')?.title).toBe('Hose');
		});

		it('goes to Recovered text when its note goes', async () => {
			fail(Infinity);
			offline = true;
			await setNoteTitle(ws, 'hose', 'Green hose');
			await engine.unsent();
			offline = false;
			leave('hose');
			await engine.pull(ws);
			expect((await kept()).map(textOf)).toEqual(['Green hose']);
			vi.mocked(local.transaction).mockRestore();
			await vi.waitFor(async () => expect(await heldOf('hose')).toEqual([[], []]), 3000);
			expect(unfinished()).toEqual([]);
			expect(pushed).toEqual([]);
			expect(await local.outbox.count()).toBe(0);
		});

		describe('with no room in localStorage either', () => {
			let isFull = true;
			let asks: ((e: Event) => void) | undefined;
			const said = () => toasts.items.map((t) => t.message);
			beforeEach(() => {
				isFull = true;
				asks = undefined;
				const real = localStorage.setItem;
				localStorage.setItem = (k, v) => {
					if (isFull) throw new DOMException('No room.', 'QuotaExceededError');
					real(k, v);
				};
				vi.stubGlobal('window', {
					addEventListener: (name: string, ask: typeof asks) => {
						if (name === 'beforeunload') asks = ask;
					},
					removeEventListener: (name: string) => {
						if (name === 'beforeunload') asks = undefined;
					}
				});
			});

			it('stays in the page, which says that it is not saved, until there is room', async () => {
				fail(Infinity);
				offline = true;
				await setNoteTitle(ws, 'hose', 'Green hose');
				await setFieldValue(ws, 'hose-field', 'Twenty feet');
				await vi.waitFor(() =>
					expect(said()).toEqual([expect.stringContaining('is not being saved')])
				);
				expect(engine.state).toBe('unsaved');
				expect(engine.pending).toBe(2);
				const leaving = { preventDefault: vi.fn() };
				asks!(leaving as never);
				expect(leaving.preventDefault).toHaveBeenCalled();
				// Signing out counts them.
				expect((await leftUnsent()).map((p) => p.op.fields)).toEqual([
					{ title: 'Green hose' },
					{ value: 'Twenty feet' }
				]);
				vi.mocked(local.transaction).mockRestore();
				await vi.waitFor(async () => expect(await local.outbox.count()).toBe(2), 5000);
				expect(engine.state).toBe('offline');
				expect(said()).toEqual([]);
				expect(asks).toBeUndefined();
				expect((await reopened()).note('hose')?.title).toBe('Green hose');
				offline = false;
				await engine.flush();
				expect(pushed.map((o) => o.fields)).toEqual([
					{ title: 'Green hose' },
					{ value: 'Twenty feet' }
				]);
			});

			it('is kept in localStorage as soon as there is room in that', async () => {
				fail(Infinity);
				offline = true;
				await setNoteTitle(ws, 'hose', 'Green hose');
				await vi.waitFor(() => expect(engine.state).toBe('unsaved'));
				isFull = false;
				await vi.waitFor(() => expect(engine.state).toBe('offline'), 3000);
				expect(JSON.stringify(unfinished())).toContain('Green hose');
				expect(said()).toEqual([]);
				expect(asks).toBeUndefined();
			});

			it('goes to the server, and the person knows that it is only there', async () => {
				fail(Infinity);
				await setNoteTitle(ws, 'hose', 'Green hose');
				await vi.waitFor(() => expect(pushed.map((o) => o.fields.title)).toEqual(['Green hose']));
				await vi.waitFor(() => expect(engine.state).toBe('synced'));
				expect(said()).toEqual([expect.stringContaining('straight to the server')]);
				expect(asks).toBeUndefined();
				offline = true;
				await setNoteTitle(ws, 'hose', 'Blue hose');
				await vi.waitFor(() =>
					expect(said()).toEqual([expect.stringContaining('is not being saved')])
				);
				offline = false;
				await vi.waitFor(() => expect(pushed).toHaveLength(2), 5000);
				await vi.waitFor(() =>
					expect(said()).toEqual([expect.stringContaining('straight to the server')])
				);
			});
		});
	});
});

describe('a quick note', () => {
	it('is made, written and filed with no connection, and goes in that order', async () => {
		offline = true;
		const garden = await createSubnotebook(ws, { name: 'Garden' });
		const note = await createNote(ws, { subnotebookId: null });
		await engine.mutate(
			ws,
			'note_update',
			'u1',
			{ note_id: note, data: typed('Buy beans.'), deleted_at: null },
			{ undoable: false }
		);
		expect(
			lib()
				.unfiled()
				.map((p) => p.id)
		).toEqual([note]);
		await moveNote(ws, note, { subnotebookId: garden, parentId: null, before: null, after: null });
		expect(lib().unfiled()).toEqual([]);
		// The app is closed and opened again, still with no connection.
		engine.stop();
		await engine.start([ws]);
		expect(lib().note(note)?.subnotebookId).toBe(garden);
		offline = false;
		await engine.flush();
		const about = pushed.filter((op) => op.id === note || op.id === garden || op.id === 'u1');
		expect(about.map((op) => op.entity)).toEqual(['subnotebook', 'note', 'note_update', 'note']);
		expect(about[1].fields).toMatchObject({ subnotebook_id: null, unfiled_by: 'ada' });
		expect(about[3].fields).toMatchObject({ subnotebook_id: garden, unfiled_by: null });
		expect(await kept()).toEqual([]);
	});
});

describe('a server put back from a backup', () => {
	it('leaves what was newer here in Recovered text, once', async () => {
		await setNoteTitle(ws, 'hose', 'Green hose');
		const more = { note_id: 'hose', data: typed('At the tap.'), deleted_at: null };
		await engine.mutate(ws, 'note_update', 'u1', more);
		await engine.flush();
		const old = '0000000000001-0000-elsewhere';
		const fields = {
			title: 'Hose',
			body: '',
			subnotebook_id: 'house',
			sort_key: 'a0',
			deleted_at: null
		};
		copy = [
			{
				entity: 'note',
				id: 'hose',
				fields,
				clocks: Object.fromEntries(Object.keys(fields).map((k) => [k, old]))
			}
		];
		epoch = 'older';
		await engine.pull(ws);
		expect(lib().note('hose')?.title).toBe('Hose');
		const all = await kept();
		const [hose, house] = all.map(textOf);
		expect(hose).toMatch(/^Title:\nGreen hose\n\nField:\nLength\n\nText:\n/);
		// Two people's first lines: which comes first is the document's to say.
		expect(hose.split('\n').slice(-3).sort()).toEqual(['', 'At the tap.', 'It leaks.']);
		// It had only what others made of the subnotebook as well.
		expect(house).toBe('House');
		expect(all[0].why).toBe('The server was restored from a backup that does not have this.');
		await engine.pull(ws);
		expect(await kept()).toHaveLength(2);
	});
});

it('undo knows nothing of a notebook this device no longer holds, nor of who was signed in before', async () => {
	await engine.setNotebooks([ws, 'w2']);
	const house = await createSubnotebook('w2', { name: 'Shed' });
	expect(engine.replica('w2')?.subnotebook(house)).toBeTruthy();
	await engine.flush();
	await engine.setNotebooks([ws]);
	expect(engine.canUndo).toBe(false);
	expect(await engine.undo()).toBe(false);
	await setNoteTitle(ws, 'hose', 'Green hose');
	expect(engine.canUndo).toBe(true);
	engine.stop();
	expect(engine.canUndo).toBe(false);
});
