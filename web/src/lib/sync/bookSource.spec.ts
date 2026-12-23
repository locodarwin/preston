// The book over the engine as it runs: IndexedDB and the server are stand-ins,
// and what another device sends arrives the way a pull brings it.
import 'fake-indexeddb/auto';
import * as Y from 'yjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LostText, SourceEvent } from '../manuscript/source';
import type { Op, OpResult } from './replica.svelte';

type Change = Pick<Op, 'entity' | 'id' | 'fields'> & { clocks: Record<string, string> };
let changes: Change[] = [];
let pushed: Op[] = [];
let refuse = false;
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
				if (path.endsWith('/bootstrap')) return { seq: 0, epoch: 'e', rows: [] };
				const after = o.params.query?.after ?? 0;
				return { seq: changes.length, more: false, changes: changes.slice(after) };
			},
			POST: async (_: string, { body }: { body: { ops: Op[] } }) => {
				reach();
				pushed.push(...body.ops);
				return {
					results: body.ops.map((op): Partial<OpResult> =>
						refuse
							? { opId: op.opId, status: 'rejected', message: 'No.' }
							: { opId: op.opId, status: 'applied' }
					)
				};
			}
		}
	};
});

const { engine } = await import('./engine.svelte');
const { Replica } = await import('./replica.svelte');
const { random } = await import('../manuscript/sample');
const { local, wipeLocal } = await import('./db');
const { toBase64, fromBase64 } = await import('./docs');
const { ProjectBook } = await import('./bookSource.svelte');
const { createProject, deleteSection, updateSection } = await import('./data');
const { saveTyping } = await import('./openBooks.svelte');
const { recoveredDB, recoveredFor } = await import('../recovered/store');
await import('../recovered/notice');

type Book = InstanceType<typeof ProjectBook>;
const ws = 'w1';
let clock = 0;
/** A clock of another device's, later than any before it. */
const later = () => `${String(Date.now() + 1000 + clock++).padStart(13, '0')}-0000-elsewhere`;

/** Another device: its rows come with the next pull. */
async function arrive(...rows: { entity: Op['entity']; id: string; fields: Op['fields'] }[]) {
	for (const r of rows) {
		const at = later();
		changes.push({
			...r,
			clocks: Object.fromEntries(Object.keys(r.fields).map((k) => [k, at]))
		});
	}
	await engine.pull(ws);
	await tick();
}
const typedIn = (section: string, update: Uint8Array, id = crypto.randomUUID() as string) => ({
	entity: 'section_update' as const,
	id,
	fields: { section_id: section, data: toBase64(update), deleted_at: null }
});
/** A moment later. Svelte's effects don't run here, so what they do is done by hand. */
const tick = async () => {
	await new Promise((r) => setTimeout(r, 5));
	for (const b of open) b.follow();
};

function addLine(doc: Y.Doc, words: string): Y.XmlText {
	const p = new Y.XmlElement('paragraph');
	const t = new Y.XmlText(words);
	doc.transact(() => {
		p.push([t]);
		doc.getXmlFragment('default').push([p]);
	}, 'typing');
	return t;
}
const lines = (doc: Y.Doc | undefined) =>
	(doc?.getXmlFragment('default').toArray() ?? []).map((p) =>
		(p as Y.XmlElement)
			.toArray()
			.map((t) => t.toString())
			.join('')
	);
function shuffled<T>(list: T[], r: () => number): T[] {
	for (let i = list.length - 1; i > 0; i--) {
		const j = Math.floor(r() * (i + 1));
		[list[i], list[j]] = [list[j], list[i]];
	}
	return list;
}
/** What a section's rows say, on their own. */
function saved(section: string): string[] {
	const doc = new Y.Doc();
	for (const r of engine.replica(ws)!.sectionUpdates(section))
		Y.applyUpdate(doc, fromBase64(String(r.values.data)));
	return lines(doc);
}
/** Another device's copy of a section, and what it does to it. */
function elsewhere(section: string, change: (doc: Y.Doc) => void): Uint8Array {
	const doc = new Y.Doc();
	for (const r of engine.replica(ws)!.sectionUpdates(section))
		Y.applyUpdate(doc, fromBase64(String(r.values.data)));
	const had = Y.encodeStateVector(doc);
	change(doc);
	return Y.encodeStateAsUpdate(doc, had);
}

let project = '';
const open: Book[] = [];
function openIt(options?: ConstructorParameters<typeof ProjectBook>[2]) {
	const book = new ProjectBook(ws, project, options);
	const events: SourceEvent[] = [];
	const lost: LostText[] = [];
	book.subscribe((e) => {
		events.push(e);
		if (e.type === 'lost') lost.push(e.lost);
	});
	open.push(book);
	return { book, events, lost, names: () => events.map((e) => e.type) };
}
const loadAll = (book: Book) => book.load(book.sections().map((s) => s.id));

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
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	await wipeLocal();
	await recoveredDB.texts.clear();
	changes = [];
	pushed = [];
	refuse = offline = false;
	engine.user = 'ada';
	await engine.start([ws]);
	project = await createProject(ws, { name: 'Low Water', type: 'novel' });
	await engine.flush();
	await tick();
});
afterEach(() => {
	for (const b of open.splice(0)) b.close();
	engine.stop();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

const sceneOf = (book: Book) => book.sections().find((s) => s.kind === 'scene')!.id;
const chapterOf = (book: Book) => book.sections().find((s) => s.kind === 'chapter')!.id;

describe('changes to the sections', () => {
	it('show before the call returns, a new section with its document', () => {
		const { book, names } = openIt();
		const place = { parentId: chapterOf(book), before: null, after: null };
		const id = book.create({ kind: 'scene', title: 'The pier' }, place);
		expect(book.sections().find((s) => s.id === id)).toMatchObject({
			title: 'The pier',
			parentId: place.parentId,
			included: true
		});
		expect(book.doc(id)).toBeInstanceOf(Y.Doc);
		expect(names()).toContain('sections');
		book.update(id, { title: 'The dock', included: false });
		expect(book.sections().find((s) => s.id === id)).toMatchObject({
			title: 'The dock',
			included: false
		});
		// The editor keeps the undo of these, so the app's own has none of them.
		const undoable = engine.canUndo;
		book.trash(id);
		expect(engine.canUndo).toBe(undoable);
		expect(book.sections().some((s) => s.id === id)).toBe(false);
	});

	it('bring a section back from the trash with the same document', async () => {
		const { book } = openIt();
		await loadAll(book);
		const chapter = chapterOf(book);
		const scene = sceneOf(book);
		const doc = book.doc(scene)!;
		addLine(doc, 'Still here.');
		book.trash(chapter);
		expect(book.sections()).toEqual([]);
		book.restore(chapter);
		expect(book.sections().map((s) => s.id)).toEqual(expect.arrayContaining([chapter, scene]));
		expect(book.doc(scene)).toBe(doc);
		expect(lines(book.doc(scene))).toEqual(['Still here.']);
	});

	it('made together are one write, words and all', async () => {
		const { book } = openIt();
		await loadAll(book);
		const scene = sceneOf(book);
		const { parentId, sortKey } = book.sections().find((s) => s.id === scene)!;
		const bulk = vi.spyOn(local.outbox, 'bulkAdd');
		const single = vi.spyOn(local.outbox, 'add');
		let made = '';
		book.together(() => {
			made = book.create({ kind: 'scene' }, { parentId, before: sortKey, after: null });
			addLine(book.doc(made)!, 'The second part.');
			addLine(book.doc(scene)!, 'The first part.');
		});
		// Kept already, by the time it returns.
		expect(saved(made)).toEqual(['The second part.']);
		expect(saved(scene)).toEqual(['The first part.']);
		await engine.unsent();
		expect(single).not.toHaveBeenCalled();
		expect(bulk).toHaveBeenCalledTimes(1);
		const ops = (bulk.mock.calls[0][0] as unknown as { op: Op }[]).map((x) => x.op.entity);
		expect(ops).toEqual(['section', 'section_update', 'section_update']);
	});

	it('are a restore where one was put back, apart from what was typed in it before', async () => {
		const { book } = openIt();
		await loadAll(book);
		const scene = sceneOf(book);
		const add = vi.spyOn(local.outbox, 'add');
		addLine(book.doc(scene)!, 'Typed.');
		book.save();
		addLine(book.doc(scene)!, 'Put back.');
		book.save(scene);
		addLine(book.doc(scene)!, 'Typed again.');
		book.save();
		await engine.unsent();
		const ops = add.mock.calls.map(([x]) => (x as unknown as { op: Op }).op);
		expect(ops.map((op) => op.restore)).toEqual([undefined, true, undefined]);
	});

	it('brought back by a draft after they were gone for good do not say everything twice', async () => {
		const { book, names } = openIt();
		await loadAll(book);
		const scene = sceneOf(book);
		addLine(book.doc(scene)!, 'She came ashore.');
		book.save();
		await engine.flush();
		await tick();
		// The server wrote its text anew, so the copy that comes has none of the old rows.
		for (const r of engine.replica(ws)!.sectionUpdates(scene))
			engine.replica(ws)!.forget('section_update', r.id);
		const fresh = new Y.Doc();
		addLine(fresh, 'She came ashore.');
		await arrive(typedIn(scene, Y.encodeStateAsUpdate(fresh)));
		expect(lines(book.doc(scene))).toEqual(['She came ashore.']);
		expect(names()).toContain('replaced');
	});

	it('merged into one row by the server stay the same document', async () => {
		const { book } = openIt();
		await loadAll(book);
		const scene = sceneOf(book);
		const doc = book.doc(scene)!;
		addLine(doc, 'One.');
		book.save();
		addLine(doc, 'Two.');
		book.save();
		const all = Y.encodeStateAsUpdate(doc);
		for (const r of engine.replica(ws)!.sectionUpdates(scene))
			engine.replica(ws)!.forget('section_update', r.id);
		addLine(doc, 'Not saved yet.');
		await arrive(typedIn(scene, all));
		expect(book.doc(scene)).toBe(doc);
		expect(lines(doc)).toEqual(['One.', 'Two.', 'Not saved yet.']);
	});

	it('from elsewhere show, and a change to the text alone is none', async () => {
		const { book, events, names } = openIt();
		await loadAll(book);
		await tick();
		events.length = 0;
		const scene = sceneOf(book);
		await arrive({ entity: 'section', id: scene, fields: { body: 'As the server wrote it.' } });
		expect(names()).not.toContain('sections');
		await arrive({ entity: 'section', id: scene, fields: { title: 'Renamed' } });
		expect(names()).toContain('sections');
		expect(book.sections().find((s) => s.id === scene)!.title).toBe('Renamed');
		void updateSection(ws, scene, { title: 'From the contents' });
		await tick();
		expect(book.sections().find((s) => s.id === scene)!.title).toBe('From the contents');
	});
});

describe('typing', () => {
	it('is saved a little at a time, or at once when asked', async () => {
		const { book } = openIt();
		await loadAll(book);
		const scene = sceneOf(book);
		const t = addLine(book.doc(scene)!, 'One');
		t.insert(3, ' two');
		expect(saved(scene)).toEqual([]);
		saveTyping();
		expect(saved(scene)).toEqual(['One two']);
		expect(engine.replica(ws)!.sectionUpdates(scene)).toHaveLength(1);
		t.insert(7, ' three');
		await vi.waitFor(() => expect(saved(scene)).toEqual(['One two three']), { timeout: 900 });
	});

	it('goes on being saved while someone types without a pause', async () => {
		const { book } = openIt();
		await loadAll(book);
		const scene = sceneOf(book);
		const t = addLine(book.doc(scene)!, 'a');
		for (let i = 0; i < 9; i++) {
			await new Promise((r) => setTimeout(r, 100));
			t.insert(0, 'a');
		}
		expect(saved(scene)[0]?.length).toBeGreaterThan(3);
	});

	it('takes what another device typed, and sends none of it back', async () => {
		const { book, events, names } = openIt();
		await loadAll(book);
		const scene = sceneOf(book);
		addLine(book.doc(scene)!, 'Mine.');
		book.save();
		await engine.flush();
		await tick();
		events.length = 0;
		const sent = pushed.length;
		await arrive(
			typedIn(
				scene,
				elsewhere(scene, (d) => void addLine(d, 'Theirs.'))
			)
		);
		expect(lines(book.doc(scene))).toEqual(['Mine.', 'Theirs.']);
		expect(names()).toEqual(['arriving', 'arrived']);
		await new Promise((r) => setTimeout(r, 600));
		await engine.flush();
		expect(pushed).toHaveLength(sent);
	});

	it('refused by the server leaves the page, for a document that is replaced', async () => {
		const { book, names } = openIt();
		await loadAll(book);
		const scene = sceneOf(book);
		addLine(book.doc(scene)!, 'Agreed.');
		book.save();
		await engine.flush();
		await tick();
		const before = book.doc(scene)!;
		refuse = true;
		addLine(before, 'Refused.');
		book.save();
		addLine(before, 'On top of it.');
		await engine.flush();
		await tick();
		expect(names()).toContain('replaced');
		expect(book.doc(scene)).not.toBe(before);
		expect(lines(book.doc(scene))).toEqual(['Agreed.']);
		await vi.waitFor(async () => {
			const kept = JSON.stringify((await recoveredFor('ada')).map((r) => r.parts));
			expect(kept).toContain('Refused.');
			expect(kept).toContain('On top of it.');
		});
	});
});

describe('the rows of a section', () => {
	/** A row with one line in it, by someone of its own. */
	const row = (section: string, words: string, deleted: string | null = null) => {
		const doc = new Y.Doc();
		addLine(doc, words);
		const r = typedIn(section, Y.encodeStateAsUpdate(doc));
		return { ...r, fields: { ...r.fields, deleted_at: deleted } };
	};
	async function withScenes(n: number) {
		const { book } = openIt();
		const place = { parentId: chapterOf(book), before: null, after: null };
		const scenes = Array.from({ length: n }, () => book.create({ kind: 'scene' }, place));
		await loadAll(book);
		await engine.flush();
		await tick();
		return { book, scenes };
	}
	const had = (book: Book, id: string) => [...lines(book.doc(id))].sort();
	// Each change asks for a send a moment later: it is over before the next test
	// clears what this device keeps.
	afterEach(async () => {
		await new Promise((r) => setTimeout(r, 60));
		await engine.flush();
	});

	it('are taken in whatever way they change', async () => {
		const { book, scenes } = await withScenes(2);
		const [a, b] = scenes;
		await arrive(row(a, 'Added.'));
		expect(had(book, a)).toEqual(['Added.']);
		// Deleted, and then not. (A pull takes a deleted one out, so it is done here.)
		const gone = row(a, 'Back again.', '2026-11-03T00:00:00Z');
		engine.replica(ws)!.local('section_update', gone.id, gone.fields);
		await tick();
		expect(had(book, a)).toEqual(['Added.']);
		engine.replica(ws)!.local('section_update', gone.id, { deleted_at: null });
		await tick();
		expect(had(book, a)).toEqual(['Added.', 'Back again.']);
		// Moved to another section.
		const moved = row(b, 'Moved.');
		await arrive(row(b, 'Stays.'), moved);
		await arrive({ ...moved, fields: { section_id: a } });
		expect(had(book, a)).toEqual(['Added.', 'Back again.', 'Moved.']);
		// The whole library read again.
		const replica = engine.replica(ws)!;
		const { id, fields, entity } = row(a, 'From a new copy.');
		replica.replaceAll([...replica.rows.values(), { entity, id, values: fields, clocks: {} }]);
		await tick();
		expect(had(book, a)).toEqual(['Added.', 'Back again.', 'From a new copy.', 'Moved.']);
		// And a library made anew, as after signing in again.
		const next = new Replica(ws, replica.clock);
		const last = row(b, 'From a new library.');
		next.replaceAll([
			...replica.rows.values(),
			{ entity, id: last.id, values: last.fields, clocks: {} }
		]);
		engine.replicas.set(ws, next);
		await tick();
		expect(had(book, b)).toEqual(['From a new library.', 'Moved.', 'Stays.']);
	});

	it('are looked at only where they changed', async () => {
		const { book, scenes } = await withScenes(12);
		await tick();
		const read = vi.spyOn(engine.replica(ws)!, 'sectionUpdates');
		await tick();
		expect(read).not.toHaveBeenCalled();
		await arrive(row(scenes[3], 'Here.'));
		expect(new Set(read.mock.calls.flat())).toEqual(new Set([scenes[3]]));
		expect(had(book, scenes[3])).toEqual(['Here.']);
	});

	it('are looked at again when what was typed could not be kept', async () => {
		const { book, scenes } = await withScenes(1);
		addLine(book.doc(scenes[0])!, 'Typed.');
		const { mutate } = engine;
		vi.spyOn(engine, 'mutate').mockImplementationOnce(async (...args) => {
			await mutate.apply(engine, args);
			throw new Error('No room.');
		});
		book.save();
		book.follow();
		const read = vi.spyOn(engine.replica(ws)!, 'sectionUpdates');
		await vi.waitFor(() => {
			book.follow();
			expect(read).toHaveBeenCalledWith(scenes[0]);
		});
	});

	it('come to what they did when every section was gone through each time', async () => {
		for (let seed = 1; seed <= 12; seed++) {
			const r = random(seed);
			const any = <T>(list: T[]) => list[Math.floor(r() * list.length)];
			const { book, scenes } = await withScenes(5);
			let replica = engine.replica(ws)!;
			const words = new Map<string, string>();
			// What each document is made of, by the rule there was: every row looked at.
			const applied = new Map(scenes.map((s) => [s, new Set<string>()]));
			const goThrough = () => {
				for (const s of scenes) {
					const [ids, set] = [replica.sectionUpdates(s).map((x) => x.id), applied.get(s)!];
					if (ids.every((id) => set.has(id))) continue;
					// None of what it has: another document, written anew.
					if (set.size && !ids.some((id) => set.has(id))) set.clear();
					for (const id of ids) set.add(id);
				}
			};
			for (let step = 0; step < 60; step++) {
				for (let n = Math.floor(r() * 3); n >= 0; n--) {
					const live = [...words.keys()].filter((id) => replica.get('section_update', id));
					const id = any(live);
					const what = r();
					if (!id || what < 0.45) {
						const made = row(any(scenes), `${seed}.${words.size}`, r() < 0.2 ? 'gone' : null);
						words.set(made.id, `${seed}.${words.size}`);
						replica.local('section_update', made.id, made.fields);
					} else if (what < 0.55) replica.local('section_update', id, { section_id: any(scenes) });
					else if (what < 0.7)
						replica.local('section_update', id, { deleted_at: r() < 0.5 ? 'gone' : null });
					else if (what < 0.78) replica.forget('section_update', id);
					else if (what < 0.84) replica.replaceAll(shuffled([...replica.rows.values()], r));
					else if (what < 0.9) {
						const next = new Replica(ws, replica.clock);
						next.replaceAll(shuffled([...replica.rows.values()], r));
						engine.replicas.set(ws, (replica = next));
					} else replica.local('section', any(scenes), { title: `T${step}` });
				}
				book.follow();
				goThrough();
				for (const s of scenes)
					expect(had(book, s), `seed ${seed}, step ${step}`).toEqual(
						[...applied.get(s)!].map((id) => words.get(id)!).sort()
					);
			}
			book.close();
			open.splice(open.indexOf(book), 1);
		}
	}, 30_000);
});

describe('text without a document', () => {
	it('is read and not changed until its document comes', async () => {
		const { book, names } = openIt();
		const scene = sceneOf(book);
		void engine.mutate(ws, 'section', scene, { body: 'From a **script**.\n\nMore.' });
		await loadAll(book);
		expect(lines(book.doc(scene))).toEqual(['From a script.', 'More.']);
		expect(book.locked(scene)).toBe(true);
		addLine(book.doc(scene)!, 'Never saved.');
		book.save();
		expect(saved(scene)).toEqual([]);
		const doc = new Y.Doc();
		addLine(doc, 'From a script.');
		await arrive(typedIn(scene, Y.encodeStateAsUpdate(doc)));
		expect(names()).toContain('replaced');
		expect(book.locked(scene)).toBe(false);
		expect(lines(book.doc(scene))).toEqual(['From a script.']);
	});
});

describe('lost words', () => {
	/** A line everyone has, in the first scene. */
	async function shared(book: Book, words = 'A line.') {
		await loadAll(book);
		const scene = sceneOf(book);
		const t = addLine(book.doc(scene)!, words);
		book.save();
		await engine.flush();
		await tick();
		return { scene, t };
	}
	const deleteAll = (d: Y.Doc) => {
		const f = d.getXmlFragment('default');
		f.delete(0, f.length);
	};

	it('are said to be mine when this device typed them, and nobody known when not', async () => {
		const { book, lost } = openIt();
		const { scene, t } = await shared(book);
		const without = elsewhere(scene, deleteAll);
		t.insert(7, ' And more of it.');
		book.save();
		await arrive(typedIn(scene, without));
		expect(lost).toHaveLength(1);
		expect(lost[0]).toMatchObject({
			sectionId: scene,
			text: ' And more of it.',
			author: 'ada',
			why: 'text-removed'
		});

		// Two others, one after the other: theirs is for their own device to keep.
		addLine(book.doc(scene)!, 'Another line.');
		book.save();
		const gone = elsewhere(scene, deleteAll);
		const more = elsewhere(scene, (d) => {
			const line = d.getXmlFragment('default').get(0) as Y.XmlElement;
			(line.get(0) as Y.XmlText).insert(0, 'Ben: ');
		});
		await arrive(typedIn(scene, more));
		await arrive(typedIn(scene, gone));
		expect(lost.slice(1).map((l) => [l.text, l.author])).toEqual([['Ben: ', null]]);
	});

	it('typed letter by letter are one passage', async () => {
		const { book, lost } = openIt();
		const { scene } = await shared(book);
		const letters: Uint8Array[] = [];
		elsewhere(scene, (d) => {
			d.on('update', (u: Uint8Array) => letters.push(u));
			const t = (d.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText;
			for (const [i, c] of [...'Late words'].entries()) t.insert(i, c);
		});
		expect(letters).toHaveLength(10);
		await arrive(typedIn(scene, elsewhere(scene, deleteAll)));
		await arrive(...letters.map((u) => typedIn(scene, u)));
		expect(lost.map((l) => l.text)).toEqual(['Late words']);
	});

	it('while the book was closed are found once when it opens', async () => {
		const first = openIt();
		const { scene, t } = await shared(first.book);
		const without = elsewhere(scene, deleteAll);
		t.insert(7, ' Typed on the train.');
		first.book.close();
		await tick();
		await arrive(typedIn(scene, without));

		const second = openIt();
		await loadAll(second.book);
		expect(lines(second.book.doc(scene))).toEqual([]);
		await second.book.findLost();
		expect(second.lost).toMatchObject([
			{ sectionId: scene, text: ' Typed on the train.', author: 'ada', why: 'text-removed' }
		]);
		second.book.close();
		await tick();

		const third = openIt();
		await loadAll(third.book);
		await third.book.findLost();
		expect(third.lost).toEqual([]);
	});

	it('are found when the app closed right after typing, on a second visit too', async () => {
		const first = openIt();
		const { scene, t } = await shared(first.book);
		t.insert(7, ' Yesterday.');
		first.book.close();
		await engine.flush();
		await tick();

		const second = openIt();
		await loadAll(second.book);
		await second.book.findLost();
		const without = elsewhere(scene, deleteAll);
		const line = second.book.doc(scene)!.getXmlFragment('default').get(0) as Y.XmlElement;
		(line.get(0) as Y.XmlText).insert(18, ' Typed on the train.');
		second.book.save();
		await new Promise((r) => setTimeout(r, 50));
		// The app is gone, with nothing closed first.
		open.splice(open.indexOf(second.book), 1);
		await arrive(typedIn(scene, without));

		const third = openIt();
		await loadAll(third.book);
		await third.book.findLost();
		expect(third.lost.map((l) => [l.text, l.author])).toEqual([[' Typed on the train.', 'ada']]);
	});

	it('while the book was closed are found though someone types as it opens', async () => {
		const first = openIt();
		const { scene, t } = await shared(first.book);
		const without = elsewhere(scene, deleteAll);
		t.insert(7, ' Typed on the train.');
		first.book.close();
		await tick();
		await arrive(typedIn(scene, without));

		const second = openIt();
		await loadAll(second.book);
		addLine(second.book.doc(scene)!, 'Straight on.');
		second.book.save();
		await new Promise((r) => setTimeout(r, 50));
		await second.book.findLost();
		expect(second.lost.map((l) => l.text)).toEqual([' Typed on the train.']);
		await second.book.findLost();
		expect(second.lost).toHaveLength(1);
	});

	it('are not what this person deleted themselves', async () => {
		const first = openIt();
		const { scene } = await shared(first.book);
		deleteAll(first.book.doc(scene)!);
		first.book.close();
		await tick();
		const second = openIt();
		await loadAll(second.book);
		await second.book.findLost();
		expect(second.lost).toEqual([]);
	});

	it('are those typed offline in a section someone else put in the trash meanwhile', async () => {
		const first = openIt();
		const { scene } = await shared(first.book);
		first.book.close();
		await tick();
		// What was sent before counts as had by everyone.
		const { book, lost } = openIt();
		await loadAll(book);
		await book.findLost();
		const line = book.doc(scene)!.getXmlFragment('default').get(0) as Y.XmlElement;
		offline = true;
		(line.get(0) as Y.XmlText).insert(7, ' Typed offline.');
		book.save();
		await engine.flush();
		offline = false;
		const deleted_at = new Date().toISOString();
		await arrive({ entity: 'section', id: scene, fields: { deleted_at } });
		expect(lost).toMatchObject([
			{ sectionId: scene, text: ' Typed offline.', author: 'ada', why: 'section-removed' }
		]);
	});

	it('are none when this person deletes the section', async () => {
		const { book, lost } = openIt();
		const { scene } = await shared(book);
		void deleteSection(ws, scene);
		await tick();
		expect(book.sections().some((s) => s.id === scene)).toBe(false);
		expect(lost).toEqual([]);
	});
});

describe('reading only', () => {
	it('is for an archived project, and is said when it changes', async () => {
		const { book, names } = openIt();
		expect(book.readOnly).toBe(false);
		const archived_at = new Date().toISOString();
		await arrive({ entity: 'project', id: project, fields: { archived_at } });
		expect(book.readOnly).toBe(true);
		expect(names()).toContain('readonly');
	});

	it('is for a section in the trash, shown with what went with it', async () => {
		const { book } = openIt();
		const chapter = chapterOf(book);
		const scene = sceneOf(book);
		book.trash(chapter);
		const { book: only } = openIt({ trashed: chapter });
		expect(only.readOnly).toBe(true);
		expect(only.sections().map((s) => s.id)).toEqual([chapter, scene]);
	});
});
