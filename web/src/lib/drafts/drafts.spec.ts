// Drafts over the engine as it runs: IndexedDB and the server are stand-ins,
// and the server's drafts are kept as it keeps them: whole or not at all, one
// sent twice once, and asking for the texts it lacks.
import 'fake-indexeddb/auto';
import * as Y from 'yjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Op, OpResult } from '../sync/replica.svelte';

type Sent = {
	id: string;
	name: string;
	note: string;
	made_at: string;
	user?: string;
	book: { title: string; subtitle: string; author: string };
	sections: { id: string; parent_id: string | null; title: string; hash: string }[];
};
type Change = Pick<Op, 'entity' | 'id' | 'fields'> & { clocks: Record<string, string> };

/** What the server has, and what went wrong on the way. */
const server = {
	changes: [] as Change[],
	pushed: [] as Op[],
	drafts: new Map<string, Sent>(),
	texts: new Map<string, string>(),
	/** What was asked, in order. */
	asked: [] as string[],
	books: {} as Record<string, string>,
	restored: [] as { draft: string; id: string }[],
	/** The draft a restore answers with in place of a new one: the last, of the same book. */
	reused: '',
	offline: false,
	/** Runs before an answer to a path, and may throw or answer in its place. */
	before: ((): unknown => undefined) as (what: string) => unknown,
	/** Runs after it was done, and may throw: the answer is lost. */
	after: (() => {}) as (what: string) => void
};
let clock = 0;
const later = () => `${String(Date.now() + 1000 + clock++).padStart(13, '0')}-0000-elsewhere`;
function arrive(entity: Op['entity'], id: string, fields: Op['fields']) {
	const at = later();
	const clocks = Object.fromEntries(Object.keys(fields).map((k) => [k, at]));
	server.changes.push({ entity, id, fields, clocks });
}

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('../api/client', async (actual) => {
	const real = await actual<typeof import('../api/client')>();
	const answer = (status: number, body: unknown) => ({
		...(status < 400 ? { data: body } : { error: body }),
		response: new Response(null, { status: status === 204 ? 204 : status })
	});
	type Asked = {
		params: {
			path?: Record<string, string>;
			query?: { after?: number; hash?: string[]; epoch?: string };
		};
		body?: never;
	};
	const run =
		(does: (path: string, o: Asked) => [number, unknown]) => async (path: string, o: Asked) => {
			const what = path.replace(/^\/libraries\/\{libraryId\}\//, '');
			if (server.offline) throw new TypeError('Failed to fetch');
			server.asked.push(what);
			const instead = server.before(what) as [number, unknown] | undefined;
			if (instead) return answer(...instead);
			const [status, body] = does(what, o);
			server.after(what);
			return answer(status, body);
		};
	return {
		...real,
		api: {
			GET: run((what, { params }) => {
				if (what === 'sync/bootstrap')
					return [
						200,
						{ seq: server.changes.length, epoch: 'e', rows: rowsNow(), books: server.books }
					];
				if (what === 'sync/changes') {
					if (!params.query!.epoch) return [410, { error: 'gone', message: 'Start again.' }];
					const changes = server.changes.slice(params.query!.after ?? 0);
					return [200, { seq: server.changes.length, more: false, changes }];
				}
				if (what === 'drafts') return [200, { items: [], next_cursor: null }];
				if (what === 'projects/{projectId}')
					return params.path!.projectId === project
						? [200, { id: project }]
						: [404, { error: 'not_found', message: 'No such project.' }];
				const d = server.drafts.get(params.path!.draftId);
				if (!d) return [404, { error: 'not_found', message: 'No such draft.' }];
				if (what === 'drafts/{draftId}') return [200, { id: d.id }];
				if (what.endsWith('/sections')) return [200, d.sections.map((s) => ({ ...s, words: 3 }))];
				const hashes = params.query?.hash ?? d.sections.map((s) => s.hash);
				return [200, hashes.map((hash) => ({ hash, text: server.texts.get(hash)! }))];
			}),
			POST: run((what, { params, body }) => {
				if (what === 'sync/push') {
					const { ops } = body as unknown as { ops: Op[] };
					server.pushed.push(...ops);
					return [
						200,
						{ results: ops.map((op): Partial<OpResult> => ({ opId: op.opId, status: 'applied' })) }
					];
				}
				if (what.endsWith('/draft-texts')) {
					const { texts } = body as unknown as { texts: { hash: string; text: string }[] };
					for (const t of texts) server.texts.set(t.hash, t.text);
					return [204, undefined];
				}
				if (what.endsWith('/restore')) {
					const { id } = body as unknown as { id: string };
					server.restored.push({ draft: params.path!.draftId, id });
					return [200, { id: server.reused || id }];
				}
				const d = body as unknown as Sent;
				if (server.drafts.has(d.id)) return [200, { id: d.id }];
				const missing = [...new Set(d.sections.map((s) => s.hash))].filter(
					(h) => !server.texts.has(h)
				);
				if (missing.length)
					return [409, { error: 'texts_missing', message: 'Send them.', missing }];
				server.drafts.set(d.id, d);
				arrive('draft', d.id, {
					project_id: params.path!.projectId,
					name: d.name,
					note: d.note,
					created_by: d.user,
					made_at: d.made_at,
					words: 3,
					sections: d.sections.length,
					book: d.book,
					automatic: false,
					deleted_at: null
				});
				return [201, { id: d.id }];
			})
		}
	};
	function rowsNow() {
		const rows = new Map<string, Change>();
		for (const c of server.changes) rows.set(`${c.entity}/${c.id}`, c);
		return [...rows.values()];
	}
});

const { ApiError } = await import('../api/client');
const { engine } = await import('../sync/engine.svelte');
const { local, wipeLocal } = await import('../sync/db');
const { toBase64, fromBase64 } = await import('../sync/docs');
const { createProject, createSection, deleteSection, updateProject } = await import('../sync/data');
const { openBook } = await import('../sync/openBooks.svelte');
const { recoveredDB, recoveredFor } = await import('../recovered/store');
const { session } = await import('../session.svelte');
await import('../recovered/notice');
const drafts = await import('./index');
const { hashOf } = await import('./text');
const { prune } = await import('./keep');
const { sendDrafts } = await import('./send');
const { crossedRows, cutShort, SAYS } = await import('../sync/testRows');

const ws = 'w1';
let project = '';
let scene = '';

/** Types a paragraph at the end of a section. */
function type(section: string, words: string) {
	const doc = new Y.Doc();
	for (const r of engine.replica(ws)!.sectionUpdates(section))
		Y.applyUpdate(doc, fromBase64(String(r.values.data)));
	const had = Y.encodeStateVector(doc);
	const p = new Y.XmlElement('paragraph');
	p.push([new Y.XmlText(words)]);
	doc.getXmlFragment('default').push([p]);
	return engine.mutate(ws, 'section_update', crypto.randomUUID(), {
		section_id: section,
		data: toBase64(Y.encodeStateAsUpdate(doc, had)),
		deleted_at: null
	});
}
/** Makes a section's text these paragraphs, each that stays as it is left alone. */
function write(section: string, paragraphs: string[]) {
	const doc = new Y.Doc();
	for (const r of engine.replica(ws)!.sectionUpdates(section))
		Y.applyUpdate(doc, fromBase64(String(r.values.data)));
	const had = Y.encodeStateVector(doc);
	const all = doc.getXmlFragment('default');
	doc.transact(() => {
		for (const [i, words] of paragraphs.entries()) {
			const there = all.get(i) as Y.XmlElement | undefined;
			if (there && String(there.get(0)) === words) continue;
			const p = new Y.XmlElement('paragraph');
			p.push([new Y.XmlText(words)]);
			if (there) all.delete(i, 1);
			all.insert(i, [p]);
		}
	});
	return engine.mutate(ws, 'section_update', crypto.randomUUID(), {
		section_id: section,
		data: toBase64(Y.encodeStateAsUpdate(doc, had)),
		deleted_at: null
	});
}
const nowIn = async (section: string) => (await drafts.bookNow(ws, project)).textOf(section);
const one = () => drafts.draftsOf(ws, project)[0];
const sent = () => [...server.drafts.values()];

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
	await recoveredDB.texts.clear();
	await wipeLocal();
	Object.assign(server, {
		changes: [],
		pushed: [],
		drafts: new Map(),
		texts: new Map(),
		asked: [],
		books: {},
		restored: [],
		reused: '',
		offline: false,
		before: () => undefined,
		after: () => {}
	});
	session.user = { id: 'ada', name: 'Ada' } as never;
	session.libraries = [{ id: ws, role: 'owner' }] as never;
	engine.user = 'ada';
	await engine.start([ws]);
	project = await createProject(ws, { name: 'The Lantern', type: 'novel' });
	scene = engine
		.replica(ws)!
		.sections(project)
		.find((s) => s.kind === 'scene')!.id;
	await type(scene, 'She came ashore.');
	await engine.flush();
});
afterEach(async () => {
	// What is still on its way has the database until it is done.
	server.offline = true;
	await engine.flush();
	await sendDrafts();
	engine.stop();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe('freezing a book', () => {
	it('takes what is being typed, and goes to the server with its texts', async () => {
		const close = openBook({ save: () => void type(scene, 'Nobody saw her.') });
		const id = await drafts.freezeBook(ws, project, { name: ' Draft 1 ', note: 'For Tam' });
		close();
		expect(one()).toMatchObject({ id, name: 'Draft 1', note: 'For Tam', words: 6, sections: 2 });
		await vi.waitFor(() => expect(one().state).toBe('saved'));
		await vi.waitFor(async () => expect(await local.drafts.count()).toBe(0));
		const [d] = sent();
		expect(d).toMatchObject({ id, name: 'Draft 1', user: 'ada', book: { title: 'The Lantern' } });
		expect(d.sections.map((s) => s.parent_id)).toEqual([null, d.sections[0].id]);
		expect(server.texts.get(d.sections[1].hash)).toBe('She came ashore.\n\nNobody saw her.');
		expect(drafts.nextDraftName(ws, project)).toBe('Draft 2');
	});

	it('works offline, holds nothing typed after it, and goes after what was typed before', async () => {
		server.offline = true;
		await type(scene, 'Before.');
		const id = await drafts.freezeBook(ws, project, { name: 'Draft 1' });
		await type(scene, 'After.');
		await engine.flush();
		expect(one()).toMatchObject({ id, state: 'waiting' });
		expect((await drafts.loadDraft(ws, id)).textOf(scene)).toBe('She came ashore.\n\nBefore.');

		server.offline = false;
		server.asked = [];
		await engine.flush();
		await vi.waitFor(() => expect(sent()).toHaveLength(1));
		expect(server.asked.indexOf('sync/push')).toBeLessThan(
			server.asked.indexOf('projects/{projectId}/drafts')
		);
		expect(server.texts.get(sent()[0].sections[1].hash)).toBe('She came ashore.\n\nBefore.');
		expect(await nowIn(scene)).toBe('She came ashore.\n\nBefore.\n\nAfter.');
	});

	it('has no NUL in its texts, which the server takes in none', async () => {
		await type(scene, 'Dig\0 first.');
		await drafts.freezeBook(ws, project, { name: 'Draft 1' });
		await vi.waitFor(() => expect(one().state).toBe('saved'));
		expect(server.texts.get(sent()[0].sections.at(-1)!.hash)).toBe(
			'She came ashore.\n\nDig first.'
		);
	});

	it('is not sent while an edit before it is still here', async () => {
		server.before = (what) =>
			what === 'sync/push' ? [500, { error: 'internal', message: 'No.' }] : undefined;
		await type(scene, 'Before.');
		await drafts.freezeBook(ws, project, { name: 'Draft 1' });
		await sendDrafts();
		expect(server.asked).not.toContain('projects/{projectId}/drafts');
		server.before = () => undefined;
		await engine.flush();
		await vi.waitFor(() => expect(sent()).toHaveLength(1));
	});

	it.each(['projects/{projectId}/drafts', 'projects/{projectId}/draft-texts'])(
		'comes through whole when an answer from %s is lost',
		async (path) => {
			let lose = 2;
			server.after = (what) => {
				if (what === path && lose-- > 0) throw new TypeError('Connection lost');
			};
			const id = await drafts.freezeBook(ws, project, { name: 'Draft 1' });
			for (let i = 0; i < 4; i++) {
				await engine.flush();
				await new Promise((r) => setTimeout(r, 20));
			}
			await vi.waitFor(() => expect(one().state).toBe('saved'));
			expect(sent().map((d) => d.id)).toEqual([id]);
			expect(drafts.draftsOf(ws, project)).toHaveLength(1);
		}
	);

	it('keeps a draft the server refuses, to send again or throw away', async () => {
		server.before = (what) =>
			what.endsWith('/drafts') ? [400, { error: 'invalid', message: 'Too many.' }] : undefined;
		const id = await drafts.freezeBook(ws, project, { name: 'Draft 1' });
		await vi.waitFor(() => expect(one()).toMatchObject({ state: 'refused', problem: 'Too many.' }));
		expect((await drafts.loadDraft(ws, id)).textOf(scene)).toBe('She came ashore.');
		server.before = () => undefined;
		await drafts.retryDraft(ws, id);
		await vi.waitFor(() => expect(one().state).toBe('saved'));

		server.offline = true;
		const other = await drafts.freezeBook(ws, project, { name: 'Draft 2' });
		await drafts.discardDraft(ws, other);
		expect(drafts.draftById(ws, other)).toBeUndefined();
		expect(await local.draftLists.get(other)).toBeUndefined();
		// What the other draft has is not thrown away with it.
		expect((await drafts.loadDraft(ws, id)).textOf(scene)).toBe('She came ashore.');
	});

	it('sends what was changed about it while it waited', async () => {
		server.after = (what) => {
			if (what.endsWith('/drafts') && server.drafts.size) throw new TypeError('Connection lost');
		};
		const id = await drafts.freezeBook(ws, project, { name: 'Draft 1' });
		await vi.waitFor(() => expect(sent()).toHaveLength(1));
		await drafts.renameDraft(ws, id, 'First');
		await drafts.deleteDraft(ws, id);
		expect(drafts.draftsInTrash(ws, project)).toMatchObject([{ id, name: 'First' }]);
		server.after = () => {};
		await engine.flush();
		await vi.waitFor(async () => expect(await local.drafts.count()).toBe(0));
		await engine.flush();
		// As one edit or two, by whether its row was here by the time it was changed.
		const edits = server.pushed.filter((o) => o.entity === 'draft').map((o) => o.fields);
		expect(Object.assign({}, ...edits)).toEqual({ name: 'First', deleted_at: expect.any(String) });
		expect(drafts.draftById(ws, id)).toMatchObject({ name: 'First', state: 'saved' });
	});

	it('shows what was changed about it while its row is the older one', async () => {
		server.after = (what) => {
			if (what.endsWith('/drafts') && server.drafts.size) throw new TypeError('Connection lost');
		};
		const id = await drafts.freezeBook(ws, project, { name: 'Draft 1' });
		await vi.waitFor(() => expect(sent()).toHaveLength(1));
		await local.drafts.update(id, { name: 'First', deletedAt: new Date().toISOString() });
		await engine.pull(ws);
		expect(engine.replica(ws)!.get('draft', id)).toBeTruthy();
		await vi.waitFor(() =>
			expect(drafts.draftsInTrash(ws, project)).toMatchObject([{ id, name: 'First' }])
		);
		expect(drafts.draftsOf(ws, project)).toEqual([]);
	});

	it('keeps the last name it was given, whether its row had come or not', async () => {
		server.after = (what) => {
			if (what.endsWith('/drafts') && server.drafts.size) throw new TypeError('Connection lost');
		};
		const id = await drafts.freezeBook(ws, project, { name: 'Draft 1' });
		await vi.waitFor(() => expect(sent()).toHaveLength(1));
		await sendDrafts();
		await drafts.renameDraft(ws, id, 'First');
		await engine.pull(ws);
		await drafts.renameDraft(ws, id, 'Second');
		server.after = () => {};
		await engine.flush();
		await vi.waitFor(async () => expect(await local.drafts.count()).toBe(0));
		expect(drafts.draftById(ws, id)!.name).toBe('Second');
		await engine.flush();
		expect(server.pushed.filter((o) => o.entity === 'draft').at(-1)!.fields.name).toBe('Second');
	});

	it('keeps the name it was changed back to, when the server has the one between', async () => {
		server.offline = true;
		const id = await drafts.freezeBook(ws, project, { name: 'Draft 1', note: 'One' });
		// Tried once under its first name, which never got there.
		server.offline = false;
		server.before = (what) => {
			if (what.endsWith('/drafts')) throw new TypeError('Failed to fetch');
		};
		await sendDrafts();
		await drafts.renameDraft(ws, id, 'First');
		await drafts.setDraftNote(ws, id, 'Two');
		server.before = () => undefined;
		server.after = (what) => {
			if (what.endsWith('/drafts') && server.drafts.size) throw new TypeError('Connection lost');
		};
		await sendDrafts();
		expect(sent()).toMatchObject([{ name: 'First', note: 'Two' }]);
		await drafts.renameDraft(ws, id, 'Draft 1');
		await drafts.setDraftNote(ws, id, 'One');
		await engine.pull(ws);
		expect(drafts.draftById(ws, id)).toMatchObject({ name: 'Draft 1', note: 'One' });
		server.after = () => {};
		await sendDrafts();
		await vi.waitFor(async () => expect(await local.drafts.count()).toBe(0));
		expect(drafts.draftById(ws, id)).toMatchObject({ name: 'Draft 1', note: 'One' });
		await engine.flush();
		const edits = server.pushed.filter((o) => o.entity === 'draft').map((o) => o.fields);
		expect(Object.assign({}, ...edits)).toEqual({ name: 'Draft 1', note: 'One' });
	});

	it('puts the words in Recovered text when the book or the library is gone', async () => {
		server.before = (what) =>
			what.endsWith('/drafts') || what === 'projects/{projectId}'
				? [404, { error: 'not_found', message: 'No such project.' }]
				: undefined;
		await drafts.freezeBook(ws, project, { name: 'Draft 1', note: 'For Tam' });
		await vi.waitFor(async () => expect(await recoveredFor('ada')).toHaveLength(1));
		await vi.waitFor(async () => expect(await local.drafts.count()).toBe(0));
		const [r] = await recoveredFor('ada');
		expect(r).toMatchObject({ name: 'Draft 1', where: 'The Lantern', why: 'No such project.' });
		expect(r.parts.map((p) => p.text)).toEqual(['For Tam', 'She came ashore.']);

		server.offline = true;
		await drafts.freezeBook(ws, project, { name: 'Draft 2' });
		await engine.setLibraries([]);
		expect((await recoveredFor('ada')).map((x) => x.name).sort()).toEqual(['Draft 1', 'Draft 2']);
		expect(await local.drafts.count()).toBe(0);
		expect(await local.draftTexts.count()).toBe(0);
	});

	it('waits while the server is too old to have drafts', async () => {
		const missing = [404, { error: 'not_found', message: 'No such endpoint.' }];
		server.before = (what) => (/(^|\/)drafts/.test(what) ? missing : undefined);
		const id = await drafts.freezeBook(ws, project, { name: 'Draft 1' });
		await vi.waitFor(() => expect(server.asked).toContain('projects/{projectId}'));
		await engine.flush();
		await sendDrafts();
		// It says that it is the server it waits for, and no connection.
		expect(one()).toMatchObject({ id, state: 'waiting', problem: '', oldServer: true });
		expect(await recoveredFor('ada')).toEqual([]);
		// It is not sent with every edit until then.
		expect(server.asked.filter((what) => what.endsWith('/drafts'))).toHaveLength(1);
		server.before = () => undefined;
		vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60 * 1000);
		await sendDrafts();
		expect(sent().map((d) => d.id)).toEqual([id]);
		expect(one()).toMatchObject({ id, state: 'saved' });
	});

	it('leaves its words in Recovered text when the session ends, and is counted before signing out', async () => {
		const { sessionEnded, warnOfUnsent } = await import('../signout');
		const { toasts } = await import('../toasts.svelte');
		vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
		vi.stubGlobal('fetch', async () => new Response(null, { status: 204 }));
		server.offline = true;
		await drafts.freezeBook(ws, project, { name: 'Draft 1' });
		expect(await warnOfUnsent(() => {})).toBe(true);
		expect(toasts.items.at(-1)!.message).toContain('1 change not sent yet');
		await sessionEnded();
		expect(await local.drafts.count()).toBe(0);
		expect(await recoveredFor('ada')).toMatchObject([
			{ name: 'Draft 1', parts: [{ text: 'She came ashore.' }] }
		]);
		expect(toasts.items.at(-1)!.message).toContain('Recovered text');
	});

	it('wants a name, and something to freeze', async () => {
		await expect(drafts.freezeBook(ws, project, { name: ' ' })).rejects.toThrow('name');
		await expect(drafts.freezeBook(ws, project, { name: 'x'.repeat(201) })).rejects.toThrow('200');
		const empty = await createProject(ws, { name: 'Empty', type: 'novel' }, { empty: true });
		await expect(drafts.freezeBook(ws, empty, { name: 'Draft 1' })).rejects.toThrow('nothing');
	});
});

describe('reading and comparing', () => {
	it('asks the server once for a draft made elsewhere, and has it offline after', async () => {
		server.texts.set(hashOf('Another text.'), 'Another text.');
		server.drafts.set('d9', {
			id: 'd9',
			name: 'Draft 9',
			note: '',
			made_at: '2026-12-01T10:00:00Z',
			book: { title: 'The Lantern', subtitle: '', author: '' },
			sections: [{ id: scene, parent_id: null, title: 'Arrival', hash: hashOf('Another text.') }]
		});
		arrive('draft', 'd9', {
			project_id: project,
			name: 'Draft 9',
			made_at: '2026-12-01T10:00:00Z'
		});
		await engine.pull(ws);
		server.offline = true;
		await expect(drafts.loadDraft(ws, 'd9')).rejects.toMatchObject({ code: 'network' });
		server.offline = false;
		expect((await drafts.loadDraft(ws, 'd9')).textOf(scene)).toBe('Another text.');
		server.offline = true;
		expect((await drafts.loadDraft(ws, 'd9')).textOf(scene)).toBe('Another text.');
		await expect(drafts.loadDraft(ws, 'never')).rejects.toMatchObject({ status: 404 });
		// Gone from the library's copy, it goes from here.
		engine.replica(ws)!.forget('draft', 'd9');
		await prune(ws);
		expect(await local.draftLists.get('d9')).toBeUndefined();
		expect(await local.draftTexts.count()).toBe(0);
	});

	it('says what changed between a draft and now', async () => {
		const chapter = engine
			.replica(ws)!
			.sections(project)
			.find((s) => s.kind === 'chapter')!.id;
		const [a, b, c, d] = [
			await createSection(ws, project, { kind: 'scene', title: 'A', parentId: chapter }),
			await createSection(ws, project, { kind: 'scene', title: 'B', parentId: chapter }),
			await createSection(ws, project, { kind: 'scene', title: 'C', parentId: chapter }),
			await createSection(ws, project, { kind: 'scene', title: 'D', parentId: chapter })
		];
		await type(c, 'The end of it.');
		const id = await drafts.freezeBook(ws, project, { name: 'Draft 1' });
		const before = await drafts.loadDraft(ws, id);
		expect(await drafts.compareBooks(before, await drafts.bookNow(ws, project))).toMatchObject({
			same: true
		});

		await type(scene, 'Nobody saw her.');
		await engine.mutate(ws, 'section', a, (r) => ({
			title: 'A, later',
			sort_key: r.section(d)!.sortKey + 'V'
		}));
		await deleteSection(ws, b);
		await updateProject(ws, project, { subtitle: 'A tide story' });
		const added = await createSection(ws, project, { kind: 'chapter', title: 'Two' });
		const after = await drafts.bookNow(ws, project);
		const changes = await drafts.compareBooks(before, after);
		expect(changes.same).toBe(false);
		expect(changes.namesChanged).toBe(true);
		const said = changes.sections.map((s) => [
			(s.after ?? s.before)!.id,
			[
				!s.before && 'added',
				!s.after && 'removed',
				s.moved && 'moved',
				s.renamed && 'renamed',
				s.textChanged && 'text'
			].filter(Boolean)
		]);
		expect(said).toEqual([
			[chapter, []],
			[scene, ['text']],
			[b, ['removed']],
			[c, []],
			[d, []],
			[a, ['moved', 'renamed']],
			[added, ['added']]
		]);
		expect(await drafts.wordsChanged(before, after)).toEqual({ added: 3, removed: 0 });
	});

	it('knows a section that was made again by what it says', async () => {
		const id = await drafts.freezeBook(ws, project, { name: 'Draft 1' });
		const before = await drafts.loadDraft(ws, id);
		const other = {
			...before,
			draftId: null,
			sections: before.sections.map((s) => (s.id === scene ? { ...s, id: 'new' } : s))
		};
		expect((await drafts.compareBooks(before, other)).same).toBe(true);
	});
});

describe('restoring', () => {
	it('puts back only the paragraphs that differ, and undoes just that', async () => {
		await type(scene, 'Nobody saw her.');
		await type(scene, 'It rained.');
		const id = await drafts.freezeBook(ws, project, { name: 'Draft 1' });
		const doc = new Y.Doc();
		for (const r of engine.replica(ws)!.sectionUpdates(scene))
			Y.applyUpdate(doc, fromBase64(String(r.values.data)));
		const had = Y.encodeStateVector(doc);
		const second = doc.getXmlFragment('default').get(1) as Y.XmlElement;
		(second.get(0) as Y.XmlText).insert(0, 'But then ');
		await engine.mutate(ws, 'section_update', crypto.randomUUID(), {
			section_id: scene,
			data: toBase64(Y.encodeStateAsUpdate(doc, had)),
			deleted_at: null
		});
		expect(await nowIn(scene)).toContain('But then Nobody');

		const { how, sectionId, undo } = await drafts.restoreScene(ws, id, scene);
		expect([how, sectionId]).toEqual(['edited', scene]);
		expect(await nowIn(scene)).toBe('She came ashore.\n\nNobody saw her.\n\nIt rained.');
		// Someone who typed in another paragraph meanwhile keeps it, in its place.
		const mine = Y.encodeStateVector(doc);
		((doc.getXmlFragment('default').get(2) as Y.XmlElement).get(0) as Y.XmlText).insert(9, ' hard');
		await engine.mutate(ws, 'section_update', crypto.randomUUID(), {
			section_id: scene,
			data: toBase64(Y.encodeStateAsUpdate(doc, mine)),
			deleted_at: null
		});
		expect(await nowIn(scene)).toBe('She came ashore.\n\nNobody saw her.\n\nIt rained hard.');
		expect(await undo()).toBe(true);
		expect(await nowIn(scene)).toBe(
			'She came ashore.\n\nBut then Nobody saw her.\n\nIt rained hard.'
		);
		expect(await undo()).toBe(false);

		await undoneThenSame();
		async function undoneThenSame() {
			await drafts.restoreScene(ws, id, scene);
			expect((await drafts.restoreScene(ws, id, scene)).how).toBe('same');
		}
	});

	// Each of these opens a paragraph that Markdown could be taken to number.
	const OPENINGS = [
		'She came ashore.',
		'No. She would not.',
		'Mr. Vale waited by the gate.',
		'I. The harbor'
	];

	it('keeps every word of paragraphs that open like a list', async () => {
		await write(scene, [...OPENINGS, 'It rained.']);
		const was = await nowIn(scene);
		const id = await drafts.freezeBook(ws, project, { name: 'Draft 1' });
		expect((await drafts.restoreScene(ws, id, scene)).how).toBe('same');
		expect(await nowIn(scene)).toBe(was);

		await write(scene, [...OPENINGS, 'It poured.']);
		const { how, undo } = await drafts.restoreScene(ws, id, scene);
		expect(how).toBe('edited');
		expect(await nowIn(scene)).toBe(was);
		await undo();
		expect(await nowIn(scene)).toBe(was.replace('rained', 'poured'));

		engine.replica(ws)!.forget('section', scene);
		const { sectionId } = await drafts.restoreScene(ws, id, scene);
		expect(await nowIn(sectionId)).toBe(was);
	});

	it('has every word of a scene whose rows are in any order, kept, put back and undone', async () => {
		const add = (id: string, data: string) =>
			engine.mutate(ws, 'section_update', id, { section_id: scene, data, deleted_at: null });
		for (const r of crossedRows()) await add(r.id, r.data);
		const was = await nowIn(scene);
		expect(was).toContain(SAYS);
		const id = await drafts.freezeBook(ws, project, { name: 'Draft 1' });
		expect((await drafts.loadDraft(ws, id)).textOf(scene)).toBe(was);
		expect((await drafts.restoreScene(ws, id, scene)).how).toBe('same');

		await write(scene, ['Another text.']);
		expect(await nowIn(scene)).not.toContain('boat');
		const { how, undo } = await drafts.restoreScene(ws, id, scene);
		expect(how).toBe('edited');
		expect(await nowIn(scene)).toBe(was);

		// What someone else sends meanwhile, in any order too, stays when it is undone.
		const [doc, sent] = [new Y.Doc(), [] as string[]];
		doc.on('update', (u: Uint8Array) => sent.push(toBase64(u)));
		const p = new Y.XmlElement('paragraph');
		p.push([new Y.XmlText('Two piers.')]);
		doc.getXmlFragment('default').push([p]);
		for (const word of ['Low tide. ', 'Dusk. ']) (p.get(0) as Y.XmlText).insert(0, word);
		for (const data of sent.reverse()) await add(crypto.randomUUID(), data);
		expect(await nowIn(scene)).toContain('Dusk. Low tide. Two piers.');
		await undo();
		const after = await nowIn(scene);
		expect(after).toContain('Dusk. Low tide. Two piers.');
		expect(after).toContain('Another text.');
		expect(after).not.toContain('boat');
	});

	it('puts back what the editor showed of a row that is cut short', async () => {
		const { rows, says } = cutShort();
		for (const { id, data } of rows)
			await engine.mutate(ws, 'section_update', id, { section_id: scene, data, deleted_at: null });
		const was = await nowIn(scene);
		expect(was).toContain(says);
		const id = await drafts.freezeBook(ws, project, { name: 'Draft 1' });
		// Read in another way than the draft was, its words would be put in a second time.
		expect((await drafts.restoreScene(ws, id, scene)).how).toBe('same');
		const doc = new Y.Doc();
		const p = new Y.XmlElement('paragraph');
		p.push([new Y.XmlText('More.')]);
		doc.getXmlFragment('default').push([p]);
		const data = toBase64(Y.encodeStateAsUpdate(doc));
		await engine.mutate(ws, 'section_update', 'more', {
			section_id: scene,
			data,
			deleted_at: null
		});
		const { undo } = await drafts.restoreScene(ws, id, scene);
		expect(await nowIn(scene)).toBe(was);
		await undo();
		expect(await nowIn(scene)).toContain('More.');
	});

	it('changes nothing when words of the text would be lost', async () => {
		const { putText } = await import('./edit');
		const was = await nowIn(scene);
		const pushed = server.pushed.length;
		// An address for a name, which is no text to whoever reads Markdown.
		await expect(
			putText(ws, scene, 'She came ashore.\n\n[Vale]: /lantern "The keeper"')
		).rejects.toMatchObject({ code: 'unreadable' });
		await engine.flush();
		expect(await nowIn(scene)).toBe(was);
		expect(server.pushed.length).toBe(pushed);
	});

	it('tells the server that it is no typing, after what was typed', async () => {
		const id = await drafts.freezeBook(ws, project, { name: 'Draft 1' });
		await type(scene, 'More.');
		await engine.flush();
		server.pushed = [];
		const close = openBook({ save: () => void type(scene, 'Typed last.') });
		const { undo } = await drafts.restoreScene(ws, id, scene);
		close();
		await undo();
		await engine.flush();
		expect(server.pushed.map((op) => op.restore)).toEqual([undefined, true, true]);
	});

	it('brings a scene back from the trash with the text of the draft', async () => {
		const id = await drafts.freezeBook(ws, project, { name: 'Draft 1' });
		await type(scene, 'More.');
		await deleteSection(ws, scene);
		const { how, undo } = await drafts.restoreScene(ws, id, scene);
		expect(how).toBe('brought back');
		expect(await nowIn(scene)).toBe('She came ashore.');
		await undo();
		expect(engine.replica(ws)!.section(scene)!.deletedAt).toBeTruthy();
	});

	it('makes a scene that is gone for good again, where it was', async () => {
		const chapter = engine.replica(ws)!.section(scene)!.parentId!;
		const last = await createSection(ws, project, { kind: 'scene', title: 'Z', parentId: chapter });
		await engine.mutate(ws, 'section', scene, { title: 'Arrival', synopsis: 'She lands.' });
		const id = await drafts.freezeBook(ws, project, { name: 'Draft 1' });
		engine.replica(ws)!.forget('section', scene);
		const { how, sectionId, undo } = await drafts.restoreScene(ws, id, scene);
		expect(how).toBe('made again');
		expect(sectionId).not.toBe(scene);
		const now = await drafts.bookNow(ws, project);
		expect(now.sections.map((s) => s.id)).toEqual([chapter, sectionId, last]);
		expect(now.sections[1]).toMatchObject({ title: 'Arrival', synopsis: 'She lands.' });
		expect(now.textOf(sectionId)).toBe('She came ashore.');
		expect(await undo()).toBe(true);
		expect(engine.replica(ws)!.section(sectionId)!.deletedAt).toBeTruthy();
	});

	it('has the server restore the book, after what is unsent, and once', async () => {
		const id = await drafts.freezeBook(ws, project, { name: 'Draft 1' });
		await vi.waitFor(() => expect(one().state).toBe('saved'));
		server.offline = true;
		await type(scene, 'Typed last.');
		await expect(drafts.restoreBook(ws, id)).rejects.toMatchObject({ code: 'network' });
		expect(server.restored).toEqual([]);

		server.offline = false;
		server.asked = [];
		server.after = (what) => {
			if (what.endsWith('/restore')) throw new TypeError('Connection lost');
		};
		await expect(drafts.restoreBook(ws, id)).rejects.toBeInstanceOf(ApiError);
		expect(server.asked[0]).toBe('sync/push');
		server.after = () => {};
		const { before } = await drafts.restoreBook(ws, id);
		expect(server.restored).toEqual([
			{ draft: id, id: before },
			{ draft: id, id: before }
		]);
		expect((await drafts.restoreBook(ws, id)).before).not.toBe(before);
	});

	it('restores again once the book has changed since an answer was lost', async () => {
		const id = await drafts.freezeBook(ws, project, { name: 'Draft 1' });
		await vi.waitFor(() => expect(one().state).toBe('saved'));
		const lose = async () => {
			server.after = (what) => {
				if (what.endsWith('/restore')) throw new TypeError('Connection lost');
			};
			await expect(drafts.restoreBook(ws, id)).rejects.toBeInstanceOf(ApiError);
			server.after = () => {};
		};
		await lose();
		await type(scene, 'An hour of new writing.');
		await lose();
		// The draft of the book before it comes: it was done.
		arrive('draft', server.restored[1].id, { project_id: project, name: 'x', automatic: true });
		await engine.pull(ws);
		await drafts.restoreBook(ws, id);
		expect(new Set(server.restored.map((r) => r.id)).size).toBe(3);
	});

	it('goes by the draft the server answers with', async () => {
		const id = await drafts.freezeBook(ws, project, { name: 'Draft 1' });
		await vi.waitFor(() => expect(one().state).toBe('saved'));
		server.reused = 'an earlier one';
		expect(await drafts.restoreBook(ws, id)).toEqual({ before: 'an earlier one' });
	});
});

describe('what someone may do', () => {
	it('goes by the book, the library and what they were given', async () => {
		const role = () => drafts.bookRole(ws, project);
		const book = (fields: Record<string, unknown>) => {
			arrive('project', project, fields);
			return engine.pull(ws);
		};
		await book({ owner_id: 'bo', private: false });
		const as = (library: string) => (session.libraries = [{ id: ws, role: library }] as never);
		expect(role()).toBe('owner');
		as('member');
		expect(role()).toBe('co_author');
		expect([drafts.mayMakeDrafts(ws, project), drafts.mayDeleteDrafts(ws, project)]).toEqual([
			true,
			false
		]);
		as('guest');
		expect(role()).toBeNull();
		as('owner');
		await book({ private: true });
		expect(role()).toBeNull();
		expect(drafts.mayReadDrafts(ws, project)).toBe(false);
		await book({ owner_id: 'ada' });
		expect(role()).toBe('owner');
		expect(drafts.bookRole(ws, 'never')).toBeNull();
	});

	it('is kept for the next start, offline, and a copy from before starts again', async () => {
		as('guest');
		server.books = { [project]: 'editor' };
		// As the server says when what someone may see has changed.
		await local.meta.put({ ws, seq: 0 });
		const start = async () => {
			engine.stop();
			await engine.start([ws]);
			await vi.waitFor(() => expect(drafts.bookRole(ws, project)).toBe('editor'));
		};
		arrive('project', project, { name: 'The Lantern', owner_id: 'bo', deleted_at: null });
		await start();
		await engine.pull(ws);
		server.offline = true;
		await start();
		expect(drafts.mayReadDrafts(ws, project)).toBe(true);
		expect(drafts.mayMakeDrafts(ws, project)).toBe(false);
		function as(library: string) {
			session.libraries = [{ id: ws, role: library }] as never;
		}
	});
});

it('reads a long book in a moment, and gives the page its turns', async () => {
	const long = Array.from({ length: 60 }, () => 'The harbor lay quiet under rain, and she waited.');
	for (let i = 0; i < 400; i++) {
		const s = await createSection(ws, project, { kind: 'scene', title: `S${i}` });
		await type(s, `${i} ${long.join(' ')}`);
	}
	let turns = 0;
	const timer = setInterval(() => turns++, 1);
	const start = performance.now();
	const book = await drafts.bookNow(ws, project);
	const took = performance.now() - start;
	clearInterval(timer);
	expect(book.sections).toHaveLength(402);
	expect(took).toBeLessThan(3000);
	expect(turns).toBeGreaterThan(2);
	console.info(`400 scenes of 540 words: ${Math.round(took)} ms, ${turns} turns`);
});
