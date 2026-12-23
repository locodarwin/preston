// A comment being written when what it is on goes: it can't be posted there anymore, so
// it is in Recovered text, once and whole, and the person is told, while the app is open.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Entity, Values } from './entities';

interface Entry {
	seq: number;
	entity: Entity;
	id: string;
	fields: Values;
	clocks: Record<string, string>;
	gone?: true;
}
let log: Entry[] = [];

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('../api/client', async (actual) => {
	const real = await actual<typeof import('../api/client')>();
	return {
		...real,
		call: (p: Promise<unknown>) => p,
		api: {
			GET: async (path: string, o: { params?: { query?: { after?: number } } }) => {
				if (path === '/auth/state') return { epoch: 'e' };
				const seq = Math.max(0, ...log.map((e) => e.seq));
				if (path.endsWith('/bootstrap')) return { seq: 0, epoch: 'e', rows: [] };
				const after = o.params?.query?.after ?? 0;
				return { seq, more: false, changes: log.filter((e) => e.seq > after) };
			},
			POST: async (_: string, { body }: { body: { ops: { opId: string }[] } }) => ({
				results: body.ops.map(({ opId }) => ({ opId, status: 'applied' }))
			})
		}
	};
});

const { engine } = await import('./engine.svelte');
const { wipeLocal } = await import('./db');
const { openText } = await import('./openTexts');
const { draftsOf, keepDraft } = await import('./commentDrafts');
const { deleteNoteComment } = await import('./noteComments');
const { recoveredDB, recoveredFor, textOf } = await import('../recovered/store');
const { toasts } = await import('../toasts.svelte');
await import('../recovered/notice');

const ws = 'w1';
const here = { user: 'ada', ws, note: 'hose' };
const AWAY = 'This note was moved to a place you can’t see, or deleted for good.';
const PLACE = 'What you were writing a comment on is gone.';
const KEPT = 'What you wrote is kept in Recovered text.';
const now = new Date().toISOString();
let said: boolean[] = [];

function tell(entity: Entity, id: string, fields: Values, gone?: true) {
	const at = `${Date.now() + log.length}-0000-elsewhere`;
	const clocks = Object.fromEntries(Object.keys(fields).map((k) => [k, at]));
	log.push({ seq: log.length + 1, entity, id, fields, clocks, ...(gone ? { gone } : {}) });
}
const texts = async () => (await recoveredFor('ada')).map(textOf);
const told = () => toasts.items.map((t) => t.message);

beforeEach(async () => {
	const kept = new Map<string, string>();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => kept.get(k) ?? null,
		setItem: (k: string, v: string) => void kept.set(k, v),
		removeItem: (k: string) => void kept.delete(k)
	});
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
	[log, said, toasts.items] = [[], [], []];
	engine.user = 'ada';
	engine.onNotesGone = (_ws, _notes, s) => void said.push(s);
	await engine.start([ws]);
	const on = { note_id: 'hose', deleted_at: null };
	tell('note', 'hose', {
		title: 'Hose',
		subnotebook_id: 'house',
		sort_key: 'a0',
		deleted_at: null
	});
	tell('note_thread', 't1', { ...on, anchor: '', quote: '' });
	tell('note_comment', 'c1', { ...on, thread_id: 't1', author_id: 'ada', body: 'Old' });
	await engine.pull(ws);
});
afterEach(async () => {
	engine.stop();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

it('is kept as its note goes out of sight, with what was typed a moment ago', async () => {
	let waits = true;
	keepDraft({ ...here, on: 'note' }, 'It leaks at');
	const close = openText({
		save: () => {
			if (waits) keepDraft({ ...here, on: 'note' }, 'It leaks at the tap');
			waits = false;
		}
	});
	tell('note', 'hose', {}, true);
	await engine.pull(ws);
	await vi.waitFor(async () => expect(await texts()).toEqual(['It leaks at the tap']));
	close();
	await vi.waitFor(() => expect(told()).toEqual([`${AWAY} ${KEPT}`]));
	// The message that the note closed would only be in the way of that.
	expect(said).toEqual([true]);
	expect((await recoveredFor('ada'))[0]).toMatchObject({ kind: 'comment', name: 'Hose' });
	expect(draftsOf('ada')).toEqual([]);
});

it.each([
	['a note put in the trash', 'words', () => tell('note', 'hose', { deleted_at: now })],
	['a thread deleted', 'reply:t1', () => tell('note_thread', 't1', { deleted_at: now })],
	['a comment being changed', 'edit:c1', () => tell('note_comment', 'c1', { deleted_at: now })],
	['a comment deleted here', 'edit:c1', () => void deleteNoteComment(ws, 'c1')]
])('is kept when it is on %s', async (_, on, go) => {
	keepDraft({ ...here, on }, 'It leaks');
	go();
	await engine.pull(ws);
	await vi.waitFor(async () => expect(await texts()).toEqual(['It leaks']));
	await vi.waitFor(() => expect(told()).toEqual([`${PLACE} ${KEPT}`]));
	expect(draftsOf('ada')).toEqual([]);
});

it('stays in its box while what it is on is there, whatever else goes', async () => {
	keepDraft({ ...here, on: 'reply:t1' }, 'It leaks');
	tell('note', 'other', { title: 'Other', sort_key: 'a1', deleted_at: now });
	tell('note', 'hose', { subnotebook_id: 'garden' });
	await engine.pull(ws);
	await engine.keepComments();
	expect(draftsOf('ada')).toHaveLength(1);
	expect(await texts()).toEqual([]);
	expect(told()).toEqual([]);
});

it('stays in its box when Recovered text can’t be written, and is kept later', async () => {
	keepDraft({ ...here, on: 'note' }, 'It leaks');
	const full = vi.spyOn(recoveredDB.texts, 'bulkAdd').mockRejectedValue(new Error('disk full'));
	tell('note', 'hose', {}, true);
	await engine.pull(ws);
	await engine.keepComments();
	expect(draftsOf('ada')).toHaveLength(1);
	full.mockRestore();
	await engine.keepComments();
	expect(await texts()).toEqual(['It leaks']);
	expect(draftsOf('ada')).toEqual([]);
});

it('is kept with its note’s name when the person is no longer in the notebook', async () => {
	keepDraft({ ...here, on: 'note' }, 'It leaks');
	// One still being loaded is not gone.
	keepDraft({ ...here, ws: 'w2', note: 'n2', on: 'note' }, 'Elsewhere');
	await engine.setNotebooks(['w2']);
	await vi.waitFor(async () => expect(await texts()).toEqual(['It leaks']));
	expect((await recoveredFor('ada'))[0].name).toBe('Hose');
	expect(draftsOf('ada').map((d) => d.text)).toEqual(['Elsewhere']);
});
