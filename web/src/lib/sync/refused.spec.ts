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
			if (path.endsWith('/bootstrap')) return { seq: 0, epoch: 'e', rows: [] };
			if (gone) throw new ApiError('gone', 'Start again.', 410);
			return { seq: 0, more: false, changes: [] };
		},
		POST: async (
			_: string,
			{ body, params }: { body: { ops: Op[] }; params: { path: { libraryId: string } } }
		) => {
			whole(body.ops, params.path.libraryId);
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
const { createProject, createSection, updateSection } = await import('./data');
const { createPage, createTemplate, setAliases, setFieldValue, updateTemplate } =
	await import('./pages');
const { pageFieldId, placeOf } = await import('./spaces');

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
const type = (section: string, words: string, id = crypto.randomUUID()) =>
	engine.mutate(ws, 'section_update', id, {
		section_id: section,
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
});
afterEach(() => {
	engine.stop();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

/** A project with one scene the server has. */
async function saved() {
	const project = await createProject(ws, { name: 'Low Water', type: 'essay' });
	const scene = engine.replica(ws)!.sections(project)[0].id;
	await updateSection(ws, scene, { title: 'The harbor' });
	await type(scene, 'The tide was out.');
	await engine.flush();
	expect(await local.outbox.count()).toBe(0);
	return { project, scene };
}

describe('a refused edit', () => {
	it.each([
		['with a code', 'This page is full.', 'doc_full'],
		['with no code', 'Something else.', undefined],
		['with nothing said', undefined, undefined]
	])('to a section text is recovered, %s', async (_, message, code) => {
		const { scene } = await saved();
		answer = refuse(message, code);
		await type(scene, 'Nobody had seen the boat.');
		const [r, ...rest] = await send();
		expect(rest).toEqual([]);
		expect(r).toMatchObject({
			key: `section:${scene}`,
			name: 'The harbor',
			where: 'Low Water',
			why: message ?? 'The server gave no reason.',
			parts: [{ label: 'Text', text: 'Nobody had seen the boat.' }]
		});
		expect(Date.now() - Date.parse(r.at)).toBeLessThan(60_000);
		// Taken back here, its editor told to build again, and not sent again.
		expect(engine.replica(ws)!.sectionUpdates(scene)).toHaveLength(1);
		expect(resetsOf(`section:${scene}`)).toBeGreaterThan(0);
		expect(await local.outbox.count()).toBe(0);
		await vi.waitFor(() => expect(toasts.items.at(-1)?.message).toContain('Recovered text'));
		expect(toasts.items.at(-1)).toMatchObject({ sticky: true, action: { label: 'Show' } });
	});

	it('to a new project keeps it, its sections and their text', async () => {
		answer = refuse('No room for another project.');
		const project = await createProject(ws, {
			name: 'Windfall',
			type: 'novel',
			description: 'A year on an island.'
		});
		const [chapter] = engine.replica(ws)!.sections(project);
		await updateSection(ws, chapter.id, { title: 'Arrival', synopsis: 'They land at dusk.' });
		const scene = await createSection(ws, project, {
			kind: 'scene',
			parentId: chapter.id,
			title: 'The pier'
		});
		await type(scene, 'The pier had lost half its boards.');
		const all = await send();
		expect(engine.replica(ws)!.project(project)).toBeUndefined();
		expect(engine.replica(ws)!.sections(project)).toEqual([]);
		const by = (key: string) => textOf(all.find((r) => r.key === key)!);
		expect(by(`project:${project}`)).toBe('Title:\nWindfall\n\nDescription:\nA year on an island.');
		expect(by(`section:${chapter.id}`)).toBe('Title:\nArrival\n\nSynopsis:\nThey land at dusk.');
		expect(by(`section:${scene}`)).toBe(
			'Title:\nThe pier\n\nText:\nThe pier had lost half its boards.'
		);
		expect(all.find((r) => r.key === `section:${scene}`)).toMatchObject({
			name: 'The pier',
			where: 'Windfall, Arrival'
		});
	});

	it('to a title or synopsis is recovered, and to an order is not', async () => {
		const { scene } = await saved();
		answer = refuse('Not now.');
		await updateSection(ws, scene, { synopsis: 'Ines looks for her brother.' });
		await engine.mutate(ws, 'section', scene, { sort_key: 'zz' });
		const all = await send();
		expect(all.map(textOf)).toEqual(['Ines looks for her brother.']);
		expect(engine.replica(ws)!.section(scene)?.synopsis).not.toBe('Ines looks for her brother.');
	});

	it('to a page, its fields, a template, a jot or a word is recovered under its name', async () => {
		const { project } = await saved();
		answer = refuse('No.');
		const template = await createTemplate(ws, 'Ship');
		const hull = { id: 'hull', name: 'Hull', kind: 'short_text' as const };
		await updateTemplate(ws, template, { fields: [hull] });
		const page = await createPage(ws, placeOf({ kind: 'project', id: project }, 'bible'), {
			title: 'The Merrow',
			template: engine.replica(ws)!.template(template)
		});
		await setAliases(ws, page, ['Old Merrow', 'the wreck']);
		await setFieldValue(ws, pageFieldId(page, 'hull'), 'Tarred oak');
		await engine.mutate(ws, 'jot', 'j1', { created_by: 'ada', body: 'Bells on the ice?' });
		await engine.mutate(ws, 'dictionary_word', 'd1', { user_id: 'ada', word: 'Merrow' });
		const all = await send();
		const by = (key: string) => textOf(all.find((r) => r.key === key)!);
		expect(all.find((r) => r.key === `page:${page}`)).toMatchObject({
			name: 'The Merrow',
			where: 'Low Water'
		});
		expect(by(`page:${page}`)).toBe(
			'Title:\nThe Merrow\n\nOther names:\nOld Merrow, the wreck\n\nHull:\nTarred oak'
		);
		expect(by(`template:${template}`)).toBe('Name:\nShip\n\nFields:\nHull');
		expect(by('jot:j1')).toBe('Bells on the ice?');
		expect(by('word:d1')).toBe('Merrow');
		expect(all).toHaveLength(4);
	});

	it('saved as another row goes without a word, since nothing is lost', async () => {
		await saved();
		answer = refuse('Saved in your own list.', 'placed_elsewhere');
		await engine.mutate(ws, 'dictionary_word', 'd1', { project_id: 'gone', word: 'Merrow' });
		expect(await send()).toEqual([]);
		expect(toasts.items).toEqual([]);
		expect(engine.replica(ws)!.get('dictionary_word', 'd1')).toBeUndefined();
		expect(await local.outbox.count()).toBe(0);
	});

	it('survives a reload, signing out and in, and shows only to whoever wrote it', async () => {
		const { scene } = await saved();
		answer = refuse('No.');
		await type(scene, 'Kept words.');
		await send();
		engine.stop();
		await wipeLocal();
		recoveredDB.close();
		await recoveredDB.open();
		expect((await recoveredFor('ada')).map(textOf)).toEqual(['Kept words.']);
		expect(await recoveredFor('ben')).toEqual([]);
	});

	it('refused twice is kept once', async () => {
		const { scene } = await saved();
		answer = refuse('No.');
		await type(scene, 'Once.');
		const op = (await local.outbox.toArray())[0];
		await send();
		// The page closed after the text was kept and before the edit was taken back.
		await local.outbox.add({ ws, op: op.op, schema: op.schema });
		expect((await send()).map(textOf)).toEqual(['Once.']);
	});

	it('stays unsent if this device cannot keep its text', async () => {
		const { scene } = await saved();
		answer = refuse('No.');
		await type(scene, 'Precious.');
		vi.spyOn(recoveredDB.texts, 'bulkAdd').mockRejectedValueOnce(new Error('disk full'));
		await engine.flush();
		expect(await local.outbox.count()).toBe(1);
		expect(engine.replica(ws)!.sectionUpdates(scene)).toHaveLength(2);
		expect((await send()).map(textOf)).toEqual(['Precious.']);
	});
});

describe('a copy started again while a refusal is on its way', () => {
	it.each([0, 1, 2, 3, 5, 8, 13, 21])('does not bring the edit back (%i steps in)', async (n) => {
		answer = refuse('No.');
		const project = await createProject(ws, { name: 'Ghost', type: 'novel' });
		gone = true;
		const sent = engine.flush();
		for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
		await Promise.all([sent, engine.pull(ws)]);
		expect(engine.replica(ws)!.project(project)).toBeUndefined();
		expect(await local.rows.where('ws').equals(ws).count()).toBe(0);
		expect((await send()).map((r) => r.name)).toEqual(['Ghost']);
	});

	it('keeps an edit made while the copy was read', async () => {
		gone = true;
		const pulling = engine.pull(ws);
		const made: Promise<string>[] = [];
		for (let i = 0; i < 12; i++) {
			made.push(createProject(ws, { name: `P${i}`, type: 'novel' }, { empty: true }));
			await new Promise((r) => setImmediate(r));
		}
		await Promise.all([pulling, ...made]);
		expect(engine.replica(ws)!.projects()).toHaveLength(12);
	});
});

describe('typing on after a refusal', () => {
	it('goes with the rest when its editor lets the document go', async () => {
		const { scene } = await saved();
		const doc = new LiveDoc(ws, { kind: 'section', id: scene });
		doc.sync(engine.replica(ws)!.sectionUpdates(scene));
		const line = (doc.fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText;
		answer = refuse('No.');
		line.insert(line.length, ' A gull');
		await doc.flush();
		await send();
		line.insert(line.length, ' called.');
		doc.discard();
		await vi.waitFor(async () =>
			expect((await recoveredFor('ada')).map(textOf)).toEqual(['The tide was out. A gull called.'])
		);
		// None of it was sent.
		expect(await local.outbox.count()).toBe(0);
	});
});

describe('a library the person is no longer in', () => {
	it('leaves what was not sent in Recovered text', async () => {
		const { scene } = await saved();
		vi.spyOn(engine, 'flush').mockResolvedValue();
		await type(scene, 'Written on the train.');
		await engine.setLibraries([]);
		vi.mocked(engine.flush).mockRestore();
		const [r] = await send();
		expect(textOf(r)).toBe('Written on the train.');
		expect(r).toMatchObject({ name: 'The harbor', why: 'You are no longer in this library.' });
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
			entity: 'section',
			id: 's',
			hlc: '1797900000000-0000-me',
			fields: { synopsis: `Held ${id}` }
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
		const { scene } = await saved();
		const keepOnce = () =>
			keepWords(
				'ada',
				ws,
				{ kind: 'section', id: scene },
				{ id: 'x-1', text: 'A gull called.', why: 'The paragraph was deleted.' },
				engine.replica(ws)
			);
		await keepOnce();
		await keepOnce();
		const all = await recoveredFor('ada');
		expect(all.map(textOf)).toEqual(['A gull called.']);
		expect(all[0]).toMatchObject({ name: 'The harbor', where: 'Low Water' });
	});
});

describe('a push refused whole', () => {
	const rename = (scene: string, title: string) => updateSection(ws, scene, { title });
	const title = (scene: string) => engine.replica(ws)!.section(scene)?.title;

	it('goes in smaller lots until the edit at fault is alone, which is recovered', async () => {
		const { project, scene } = await saved();
		const other = await createSection(ws, project, { kind: 'scene' });
		await engine.flush();
		pushed = [];
		whole = (ops) => {
			if (ops.some((op) => op.fields.synopsis === 'Bad'))
				throw new ApiError('invalid', 'The request could not be read.', 400);
		};
		for (let i = 0; i < 9; i++) await rename(scene, `Title ${i}`);
		await updateSection(ws, other, { synopsis: 'Bad' });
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
		const { scene } = await saved();
		whole = (ops) => {
			if (ops.length > 3) throw new ApiError('http_413', 'The server answered 413.', 413);
		};
		pushed = [];
		for (let i = 0; i < 10; i++) await rename(scene, `Title ${i}`);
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
		const { scene } = await saved();
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		try {
			whole = () => {
				throw err;
			};
			await rename(scene, 'The pier');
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
			expect(title(scene)).toBe('The pier');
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
		const { scene } = await saved();
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		try {
			whole = () => {
				throw new ApiError('internal', 'Preston is not itself.', 500);
			};
			await rename(scene, 'The pier');
			await engine.flush();
			whole = () => {};
			pushed = [];
			vi.advanceTimersByTime(5000);
			for (let i = 0; i < 500 && engine.state !== 'synced'; i++)
				await new Promise((r) => setImmediate(r));
			expect(pushed.map((op) => op.fields.title)).toEqual(['The pier']);
			expect(await local.outbox.count()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it("of one library leaves another's edits going", async () => {
		await engine.setLibraries([ws, 'w2']);
		whole = (_, to) => {
			if (to === ws) throw new ApiError('internal', 'Preston is not itself.', 500);
		};
		await createProject(ws, { name: 'Low Water', type: 'essay' });
		await createProject('w2', { name: 'Windfall', type: 'essay' });
		await engine.flush();
		expect(pushed.map((op) => op.fields.name).filter(Boolean)).toEqual(['Windfall']);
		const left = await local.outbox.toArray();
		expect(left.length).toBeGreaterThan(0);
		expect(left.every((p) => p.ws === ws)).toBe(true);
		expect(engine.state).toBe('waiting');
	});
});
