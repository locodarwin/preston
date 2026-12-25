// Words that lose their place on a note, over the engine as it runs:
// IndexedDB and the server are stand-ins, and what another device sends
// arrives the way a pull brings it.
import 'fake-indexeddb/auto';
import * as Y from 'yjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Op, OpResult } from './replica.svelte';

type Change = Pick<Op, 'entity' | 'id' | 'fields'> & { clocks: Record<string, string> };
let changes: Change[] = [];
let offline = false;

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
			GET: async (path: string, o: { params: { query?: { after?: number } } }) => {
				reach();
				if (path.endsWith('/bootstrap')) return { seq: 0, epoch: 'e', subnotebooks: {}, rows: [] };
				const after = o.params.query?.after ?? 0;
				return { seq: changes.length, more: false, changes: changes.slice(after) };
			},
			POST: async (_: string, { body }: { body: { ops: Op[] } }) => {
				reach();
				return {
					results: body.ops.map((op): Partial<OpResult> => ({ opId: op.opId, status: 'applied' }))
				};
			}
		}
	};
});

const { engine } = await import('./engine.svelte');
const { local, wipeLocal } = await import('./db');
const { LiveDoc, toBase64, fromBase64 } = await import('./docs');
const { notesIn, watchNote } = await import('./lostInNotes.svelte');
const { noteUndo } = await import('../docs/undo');
const { getSchema } = await import('@tiptap/core');
const { docExtensions } = await import('../docs/extensions');
const { readText } = await import('../livetext/ytext');
const { writeText } = await import('../livetext/write');
const { ySyncPluginKey } = await import('@tiptap/y-tiptap');
const { recoveredDB, recoveredFor, textOf } = await import('../recovered/store');
await import('../recovered/notice');

const ws = 'w1';
const note = 'p1';
let clock = 0;
let people = 0;

/** Another device: its rows come with the next pull. */
async function arrive(entity: Op['entity'], id: string, fields: Op['fields']) {
	const at = `${String(Date.now() + 1000 + clock++).padStart(13, '0')}-0000-elsewhere`;
	const clocks = Object.fromEntries(Object.keys(fields).map((k) => [k, at]));
	changes.push({ entity, id, fields, clocks });
	await engine.pull(ws);
}
const arriveTyped = (update: Uint8Array) =>
	arrive('note_update', crypto.randomUUID(), {
		note_id: note,
		data: toBase64(update),
		deleted_at: null
	});
const rows = () => engine.replica(ws)!.noteUpdates(note);

/** The note as an editor has it. */
async function openNote() {
	const doc = new LiveDoc(ws, note);
	doc.sync(rows());
	const unwatch = watchNote(ws, doc);
	await notesIn(ws).ready;
	return {
		doc,
		/** Svelte's effects don't run here, so what they do is done by hand. */
		sync: () => doc.sync(rows()),
		close: async () => {
			unwatch();
			await doc.close();
		}
	};
}
const text = (doc: Y.Doc, i = 0) =>
	(doc.getXmlFragment('default').get(i) as Y.XmlElement).get(0) as Y.XmlText;
function addLine(doc: Y.Doc, words: string) {
	const p = new Y.XmlElement('paragraph');
	p.push([new Y.XmlText(words)]);
	doc.getXmlFragment('default').push([p]);
}
/** What another device does to the note as this one has it saved. */
function elsewhere(change: (doc: Y.Doc) => void): Uint8Array {
	const doc = new Y.Doc();
	for (const r of rows()) Y.applyUpdate(doc, fromBase64(String(r.values.data)));
	const had = Y.encodeStateVector(doc);
	change(doc);
	return Y.encodeStateAsUpdate(doc, had);
}
const startAgain = (d: Y.Doc) => {
	d.getXmlFragment('default').delete(0, 2);
	addLine(d, 'Low tide.');
	addLine(d, 'Two piers.');
};
const deleteFirst = (d: Y.Doc) => d.getXmlFragment('default').delete(0, 1);

/** What is in Recovered text, once anything on its way is there. */
async function kept() {
	await new Promise((r) => setTimeout(r, 260));
	return (await recoveredFor(engine.user!)).map((r) => [r.name, textOf(r), r.why]);
}
const DELETED = 'The paragraph it was in was deleted, or moved out of the note, on another device.';

beforeEach(async () => {
	vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} });
	vi.stubGlobal('document', { addEventListener: () => {}, removeEventListener: () => {} });
	vi.stubGlobal('location', { protocol: 'http:', host: 'localhost' });
	vi.stubGlobal(
		'WebSocket',
		class {
			static OPEN = 1;
			readyState = 0;
			close() {}
		}
	);
	await wipeLocal();
	await recoveredDB.texts.clear();
	changes = [];
	offline = false;
	// Someone new each time, of whom this device knows nothing.
	engine.user = `ada-${people++}`;
	await engine.start([ws]);
	await arrive('note', note, { title: 'The boat', subnotebook_id: 's1', deleted_at: null });
	const doc = new Y.Doc();
	addLine(doc, 'Low tide.');
	addLine(doc, 'Two piers.');
	await arriveTyped(Y.encodeStateAsUpdate(doc));
});
afterEach(() => {
	engine.stop();
	vi.unstubAllGlobals();
});

/** The first line made a heading, as an editor does it. */
const headFirst = (d: Y.Doc) => {
	const schema = getSchema(docExtensions());
	const [first, ...rest] = readText(d.getXmlFragment('default'), schema);
	const head = schema.nodes.heading.create({ level: 2 }, first.content);
	writeText(d.getXmlFragment('default'), schema.nodes.doc.create(null, [head, ...rest]));
};
const said = () => {
	const doc = new Y.Doc();
	for (const r of rows()) Y.applyUpdate(doc, fromBase64(String(r.values.data)));
	return doc.getXmlFragment('default').toString();
};

describe('words typed in a line that someone else wrote again elsewhere', () => {
	// In a place where this person may write.
	beforeEach(() => arrive('note', note, { subnotebook_id: null }));
	const HEAD = '<heading level="2">Low tide. Typed.</heading><paragraph>Two piers.</paragraph>';
	it('go along while the note is open, and are sent', async () => {
		const { doc, sync, close } = await openNote();
		const change = elsewhere(headFirst);
		text(doc.ydoc).insert(9, ' Typed.');
		await doc.flush();
		await arriveTyped(change);
		sync();
		expect(doc.fragment.toString()).toBe(HEAD);
		await close();
		expect(said()).toBe(HEAD);
		expect(await kept()).toEqual([]);
	});
	it('go along when it is closed, once, and when it opens after', async () => {
		for (const opens of [false, true]) {
			const { doc, close } = await openNote();
			const change = elsewhere(headFirst);
			text(doc.ydoc).insert(9, ' Typed.');
			await close();
			await arriveTyped(change);
			if (opens) await (await openNote()).close();
			notesIn(ws).follow();
			notesIn(ws).follow();
			await (await openNote()).close();
			expect(said()).toBe(HEAD);
			expect(await kept()).toEqual([]);
			await arriveTyped(elsewhere(startAgain));
		}
	});
	it('are kept in Recovered text when the note is locked by then', async () => {
		const { doc, close } = await openNote();
		const change = elsewhere(headFirst);
		text(doc.ydoc).insert(9, ' Typed.');
		await close();
		await arrive('note', note, { locked_at: new Date().toISOString(), locked_by: 'ben' });
		await arriveTyped(change);
		const had = rows().length;
		notesIn(ws).follow();
		await vi.waitFor(async () => expect((await kept()).map((k) => k[1])).toEqual([' Typed.']));
		expect(rows()).toHaveLength(had);
	});
});

describe('words on a note that lose their place', () => {
	it('are kept when they were moved into a line that someone else deletes', async () => {
		const { doc, sync, close } = await openNote();
		const without = elsewhere(deleteFirst);
		// As a cut and a paste do.
		doc.ydoc.transact(() => {
			text(doc.ydoc, 1).delete(3, 7);
			text(doc.ydoc).insert(9, ' piers.');
		}, 'typing');
		await doc.flush();
		await arriveTyped(without);
		sync();
		expect(doc.fragment.toString()).toBe('<paragraph>Two</paragraph>');
		expect(await kept()).toEqual([['The boat', ' piers.', DELETED]]);
		await close();
	});

	it('are kept when they were written in the Markdown view, by its copy of the note', async () => {
		const { doc, sync, close } = await openNote();
		const without = elsewhere(deleteFirst);
		const copy = new Y.Doc();
		Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc.ydoc));
		const had = Y.encodeStateVector(copy);
		text(copy).insert(9, ' No boats.');
		Y.applyUpdate(doc.ydoc, Y.encodeStateAsUpdate(copy, had), 'typing');
		await arriveTyped(without);
		sync();
		expect((await kept()).map((k) => k[1])).toEqual([' No boats.']);
		await close();
	});

	it('are whole, however many rows took them away', async () => {
		const { doc, sync, close } = await openNote();
		const cuts: Uint8Array[] = [];
		elsewhere((d) => {
			d.on('update', (u: Uint8Array) => cuts.push(u));
			text(d).delete(0, 4);
			deleteFirst(d);
		});
		for (const [i, c] of [...' Fog.'].entries()) text(doc.ydoc).insert(9 + i, c);
		for (const u of cuts) await arriveTyped(u);
		sync();
		expect((await kept()).map((k) => k[1])).toEqual([' Fog.']);
		await close();
	});

	it('are not anyone else’s, nor what this person deleted', async () => {
		const { doc, sync, close } = await openNote();
		const without = elsewhere(deleteFirst);
		await arriveTyped(elsewhere((d) => text(d).insert(0, 'Ben: ')));
		sync();
		text(doc.ydoc, 1).insert(0, 'Not this. ');
		text(doc.ydoc, 1).delete(0, 10);
		await arriveTyped(without);
		sync();
		expect(await kept()).toEqual([]);
		await close();
	});

	it('are found when the note is not open, and once', async () => {
		const { doc, close } = await openNote();
		const without = elsewhere(deleteFirst);
		text(doc.ydoc).insert(9, ' Typed on the train.');
		await close();
		notesIn(ws).follow();
		expect(await kept()).toEqual([]);
		await arriveTyped(without);
		notesIn(ws).follow();
		expect((await kept()).map((k) => k[1])).toEqual([' Typed on the train.']);
		await recoveredDB.texts.clear();
		notesIn(ws).follow();
		const again = await openNote();
		await again.close();
		expect(await kept()).toEqual([]);
	});

	it('are found by what the device kept, after the app was closed', async () => {
		const { doc, close } = await openNote();
		const without = elsewhere(deleteFirst);
		text(doc.ydoc).insert(9, ' Typed on the train.');
		await close();
		await vi.waitFor(async () => expect(await local.written.count()).toBe(1));
		await arriveTyped(without);
		// The same person, with nothing in memory.
		vi.resetModules();
		const later = await import('./lostInNotes.svelte');
		const { engine: fresh } = await import('./engine.svelte');
		fresh.user = engine.user;
		await fresh.start([ws]);
		await later.notesIn(ws).ready;
		later.notesIn(ws).follow();
		expect((await kept()).map((k) => k[1])).toEqual([' Typed on the train.']);
		fresh.stop();
	});

	it('are found when the app closed right after typing, on a second visit too', async () => {
		const first = await openNote();
		text(first.doc.ydoc, 1).insert(10, ' Yesterday.');
		await first.close();
		await vi.waitFor(async () => expect(await local.written.count()).toBe(1));
		const { doc } = await openNote();
		const without = elsewhere(deleteFirst);
		text(doc.ydoc).insert(9, ' Typed on the train.');
		await doc.flush();
		await new Promise((r) => setTimeout(r, 100));
		// The app is gone, with nothing closed first.
		engine.stop();
		vi.resetModules();
		const later = await import('./lostInNotes.svelte');
		const { engine: fresh } = await import('./engine.svelte');
		fresh.user = engine.user;
		await fresh.start([ws]);
		const data = { note_id: note, data: toBase64(without), deleted_at: null };
		const at = '9999999999999-0000-elsewhere';
		const clocks = { note_id: at, data: at, deleted_at: at };
		changes.push({ entity: 'note_update', id: crypto.randomUUID(), fields: data, clocks });
		await fresh.pull(ws);
		await later.notesIn(ws).ready;
		later.notesIn(ws).follow();
		expect((await kept()).map((k) => k[1])).toEqual([' Typed on the train.']);
		fresh.stop();
	});

	it('are not someone else’s that this person deleted and brought back', async () => {
		const { doc, sync, close } = await openNote();
		const undo = noteUndo(doc.fragment);
		const without = elsewhere(deleteFirst);
		const change = (run: () => void) => doc.ydoc.transact(run, ySyncPluginKey);
		change(() => text(doc.ydoc).delete(0, 3));
		undo.undo();
		undo.redo();
		undo.undo();
		expect(text(doc.ydoc).toString()).toBe('Low tide.');
		change(() => text(doc.ydoc).insert(9, ' No boats.'));
		await arriveTyped(without);
		sync();
		expect((await kept()).map((k) => k[1])).toEqual([' No boats.']);
		await close();
	});

	it('are none in a note that goes to the trash once everyone has them', async () => {
		const { doc, close } = await openNote();
		text(doc.ydoc).insert(9, ' Everyone has read this.');
		await close();
		await engine.flush();
		notesIn(ws).heard();
		await arrive('note', note, { deleted_at: new Date().toISOString() });
		notesIn(ws).follow();
		expect(await kept()).toEqual([]);
	});

	it('are said before they are taken to be heard, with no note on the screen', async () => {
		const { doc, close } = await openNote();
		text(doc.ydoc).insert(9, ' Just now.');
		await close();
		await engine.flush();
		await arrive('note', note, { deleted_at: new Date().toISOString() });
		notesIn(ws).heard();
		expect((await kept()).map((k) => k[1])).toEqual([' Just now.']);
	});

	it('are those in a note someone else put in the trash meanwhile', async () => {
		const { doc, close } = await openNote();
		offline = true;
		text(doc.ydoc).insert(9, ' Typed offline.');
		await close();
		await engine.flush();
		offline = false;
		await arrive('note', note, { deleted_at: new Date().toISOString() });
		notesIn(ws).follow();
		notesIn(ws).follow();
		expect(await kept()).toEqual([
			['The boat', ' Typed offline.', 'The note it was in is in the trash.']
		]);
		const { toasts } = await import('../toasts.svelte');
		expect(toasts.items.at(-1)?.message).toBe(
			'"The boat" was moved to the trash. What you wrote is kept in Recovered text.'
		);
	});

	it('are none when this person puts the note in the trash', async () => {
		const { doc, close } = await openNote();
		text(doc.ydoc).insert(9, ' And more.');
		await close();
		await engine.mutate(ws, 'note', note, { deleted_at: new Date().toISOString() });
		notesIn(ws).follow();
		expect(await kept()).toEqual([]);
	});
});
