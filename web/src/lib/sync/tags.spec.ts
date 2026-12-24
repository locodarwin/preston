// Tags on this device: put on, taken off and changed everywhere, each one step to undo, on
// the notes this person can change and no others; and a copy of a notebook from before
// there were tags.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Values } from './entities';
import type { Op, OpResult, Row } from './replica.svelte';

let pushes: Op[] = [];
let offline = false;
let answer: (op: Op) => Partial<OpResult> = () => ({});

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('../api/client', async (actual) => {
	const real = await actual<typeof import('../api/client')>();
	return {
		...real,
		call: (p: Promise<unknown>) => p,
		api: {
			GET: async (path: string) => {
				if (path === '/auth/state') return { epoch: 'e' };
				if (path.endsWith('/bootstrap')) return { seq: 0, epoch: 'e', rows: [] };
				return { seq: 0, more: false, changes: [] };
			},
			POST: async (_: string, { body }: { body: { ops: Op[] } }) => {
				if (offline) throw new real.ApiError('network', 'No network.', 0);
				pushes.push(...body.ops);
				return {
					results: body.ops.map((op) => ({ opId: op.opId, status: 'applied', ...answer(op) }))
				};
			}
		}
	};
});

const { engine } = await import('./engine.svelte');
const { local, wipeLocal } = await import('./db');
const { hasOnlyText } = await import('./blankNotes');
const { asWritten, doPlan, howMany, planTagChange, setTag, setTemplateTag } =
	await import('./tags');
const { createNote, setNoteTemplate, tagsLeftOut } = await import('./notes');
const { toasts } = await import('../toasts.svelte');

let made = 0;
/** A note as this device has stored it, the first given the oldest. */
function note(id: string, tags: string[] | undefined, extra: Values = {}): Row {
	const values: Values = { title: id, body: '', created_by: 'ada', deleted_at: null, ...extra };
	if (tags) values.tags = tags;
	const at = `${1_790_000_000_000 + made++}-0000-s`;
	const clocks = Object.fromEntries(Object.keys(values).map((k) => [k, at]));
	return { entity: 'note', id, values, clocks };
}
/** A template, as an older device has it when no tags are given. */
function template(id: string, tags?: string[], extra: Values = {}): Row {
	const values: Values = {
		name: id,
		color: 'blue',
		fields: [],
		body: '',
		sort_key: id,
		deleted_at: null,
		...(tags ? { tags } : {}),
		...extra
	};
	return { entity: 'note_template', id, values, clocks: {} };
}
const sample = (rows: Row[]) => {
	const ws = `tags-${Math.random()}`;
	return { ws, replica: engine.sample(ws, rows) };
};

beforeEach(() => {
	const kept = new Map<string, string>();
	vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} });
	vi.stubGlobal('location', { protocol: 'http:', host: 'localhost' });
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => kept.get(k) ?? null,
		setItem: (k: string, v: string) => void kept.set(k, v),
		removeItem: (k: string) => void kept.delete(k)
	});
	vi.stubGlobal(
		'WebSocket',
		class {
			close() {}
		}
	);
	vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	pushes = [];
	offline = false;
	answer = () => ({});
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe('putting on and taking off', () => {
	it('is one step for all of them, and says which it left', async () => {
		const { ws, replica } = sample([
			note('a', ['House']),
			note('b', ['plan']),
			note('c', []),
			note('locked', [], { locked_by: 'ada', locked_at: '2026-12-01T00:00:00Z' }),
			note(
				'full',
				[...Array(50)].map((_, i) => `t${i}`)
			)
		]);
		const step = setTag(ws, ['a', 'b', 'c', 'locked', 'full'], 'house', true);
		await step.done;
		expect(step).toMatchObject({ changed: 2, kept: 1, full: 1 });
		// As it is written already.
		expect(replica.note('b')!.tags).toEqual(['plan', 'House']);
		expect(replica.note('c')!.tags).toEqual(['House']);
		expect(replica.note('locked')!.tags).toEqual([]);
		await step.undo();
		expect(replica.note('a')!.tags).toEqual(['House']);
		expect(replica.note('b')!.tags).toEqual(['plan']);
		expect(replica.note('c')!.tags).toEqual([]);
	});

	it('takes off that one, not those inside it', async () => {
		const { ws, replica } = sample([note('a', ['house', 'house/roof'])]);
		await setTag(ws, ['a'], 'HOUSE', false).done;
		expect(replica.note('a')!.tags).toEqual(['house/roof']);
	});

	it('writes as much of a new tag as is there the way it is there', () => {
		const { ws } = sample([note('a', ['House/Roof'])]);
		expect(asWritten(ws, 'house')).toBe('House');
		expect(asWritten(ws, 'house/roof/tiles')).toBe('House/Roof/tiles');
		expect(asWritten(ws, 'houses')).toBe('houses');
	});
});

describe('done, undone, and done again, each change ends as it did the first time', () => {
	const everywhere = (from: string, to: string) => (ws: string) =>
		doPlan(ws, planTagChange(ws, from, to));
	const changes: [string, (ws: string) => { done: Promise<unknown>; undo: () => unknown }][] = [
		['put on one', (ws) => setTag(ws, ['b'], 'car', true)],
		['taken off one', (ws) => setTag(ws, ['a'], 'house', false)],
		['put on several', (ws) => setTag(ws, ['a', 'b', 'c'], 'car', true)],
		['taken off several', (ws) => setTag(ws, ['a', 'c'], 'plan', false)],
		['renamed', everywhere('house', 'home')],
		['in other capitals', everywhere('house', 'HOUSE')],
		['merged', everywhere('house', 'plan')],
		['taken off everywhere', everywhere('house', '')],
		['put on a template', (ws) => setTemplateTag(ws, 't', 'car', true)],
		['taken off a template', (ws) => setTemplateTag(ws, 't', 'plan', false)]
	];
	it.each(changes)('%s', async (_, change) => {
		const { ws, replica } = sample([
			note('a', ['house', 'plan', 'house/roof']),
			note('b', []),
			note('c', ['plan', 'house']),
			template('t', ['house', 'plan'])
		]);
		const all = () => [
			...['a', 'b', 'c'].map((id) => replica.note(id)!.tags),
			replica.template('t')!.tags
		];
		const was = all();
		const first = change(ws);
		await first.done;
		const is = all();
		expect(is).not.toEqual(was);
		await first.undo();
		expect(all()).toEqual(was);
		const again = change(ws);
		await again.done;
		expect(all()).toEqual(is);
		await again.undo();
		expect(all()).toEqual(was);
	});
});

it('a note that has only a tag is as blank as one that has none', () => {
	const { ws } = sample([
		note('a', ['house'], { title: '' }),
		note('b', ['house'], { title: '', aliases: ['Home'] })
	]);
	expect(hasOnlyText(ws, 'a')).toBe(true);
	expect(hasOnlyText(ws, 'b')).toBe(false);
});

describe('templates', () => {
	it('are given tags and lose them, each with its undo, and no note changes', async () => {
		const { ws, replica } = sample([
			note('a', ['House'], { template_id: 'repair' }),
			template('repair')
		]);
		expect(replica.template('repair')!.tags).toEqual([]);
		const on = setTemplateTag(ws, 'repair', 'house/roof', true);
		await on.done;
		expect(on).toMatchObject({ changed: 1, kept: 0, full: 0 });
		expect(replica.template('repair')!.tags).toEqual(['House/roof']);
		expect(setTemplateTag(ws, 'repair', 'HOUSE/ROOF', true).changed).toBe(0);
		await on.undo();
		// One from before there were tags goes back to none, which the server takes.
		expect(replica.get('note_template', 'repair')!.values.tags).toEqual([]);
		expect(replica.note('a')!.tags).toEqual(['House']);
		await engine.mutate(ws, 'note_template', 'repair', {
			tags: [...Array(50)].map((_, i) => `t${i}`)
		});
		expect(setTemplateTag(ws, 'repair', 'more', true)).toMatchObject({ changed: 0, full: 1 });
	});

	it('give their tags to a note made from them, and to one that comes to use them', async () => {
		const { ws, replica } = sample([
			note('a', ['mine', 'HOUSE'], { subnotebook_id: null, sort_key: 'a0' }),
			template('repair', ['house', 'plan']),
			template('trip', ['away'])
		]);
		const made = await createNote(ws, {
			subnotebookId: null,
			template: replica.template('repair'),
			tags: ['Plan', 'own']
		});
		expect(replica.note(made)!.tags).toEqual(['house', 'plan', 'own']);
		await engine.mutate(ws, 'note_template', 'repair', { tags: ['other'] });
		expect(replica.note(made)!.tags).toEqual(['house', 'plan', 'own']);
		// Added to its own; and another template, or none, takes nothing off.
		await engine.mutate(ws, 'note_template', 'repair', { tags: ['house', 'plan'] });
		const step = engine.track(() => setNoteTemplate(ws, 'a', replica.template('repair')!));
		await step.done;
		expect(replica.note('a')!.tags).toEqual(['mine', 'HOUSE', 'plan']);
		await step.undo();
		expect(replica.note('a')).toMatchObject({ tags: ['mine', 'HOUSE'], templateId: null });
		await setNoteTemplate(ws, made, replica.template('trip')!);
		await setNoteTemplate(ws, made, null);
		expect(replica.note(made)!.tags).toEqual(['house', 'plan', 'own', 'away']);
	});

	it('are no notes, and change with a tag changed everywhere, in one undo', async () => {
		const { ws, replica } = sample([
			note('a', ['house']),
			template('repair', ['house/roof', 'plan']),
			template('gone', ['binned'], { deleted_at: '2026-12-01T00:00:00Z' })
		]);
		const counts = () => [...replica.tags().values()].map((t) => `${t.tag} ${t.notes} ${t.own}`);
		expect(counts()).toEqual(['house 1 1', 'house/roof 0 0', 'plan 0 0']);
		const plan = planTagChange(ws, 'house', 'home');
		expect(howMany(plan.changes.size, plan.templates.size)).toBe('1 note and 1 template');
		const step = doPlan(ws, plan);
		await step.done;
		expect(step.changed).toBe(1);
		expect(replica.template('repair')!.tags).toEqual(['home/roof', 'plan']);
		expect(counts()).toEqual(['home 1 1', 'home/roof 0 0', 'plan 0 0']);
		await step.undo();
		expect(replica.template('repair')!.tags).toEqual(['house/roof', 'plan']);
		expect(replica.note('a')!.tags).toEqual(['house']);
		// A tag that only a template has can be taken off too.
		await doPlan(ws, planTagChange(ws, 'plan', '')).done;
		expect(counts()).toEqual(['house 1 1', 'house/roof 0 0']);
	});
});

describe('changing one everywhere', () => {
	const rows = () => [
		note('old', ['House', 'plan'], { body: 'My #house.' }),
		note('new', ['house/roof', 'home']),
		note('locked', ['house'], { locked_by: 'ada', locked_at: '2026-12-01T00:00:00Z' }),
		note('gone', ['house'], { deleted_at: '2026-12-01T00:00:00Z' }),
		note('hidden', ['house'], { subnotebook_id: 'read' })
	];

	it('says beforehand what it will do, does that, and undoes it at once', async () => {
		const { ws, replica } = sample(rows());
		const plan = planTagChange(ws, 'house', 'HOME');
		// The one that is there, as it is written, and nobody's text.
		expect(plan).toMatchObject({ to: 'home', merges: true, kept: 2, wrong: '' });
		expect(replica.note('old')!.tags).toEqual(['House', 'plan']);
		const step = doPlan(ws, plan);
		await step.done;
		expect(step.changed).toBe(2);
		expect(replica.note('old')).toMatchObject({ tags: ['home', 'plan'], body: 'My #house.' });
		expect(replica.note('new')!.tags).toEqual(['home/roof', 'home']);
		expect(replica.note('locked')!.tags).toEqual(['house']);
		await step.undo();
		expect(replica.note('old')!.tags).toEqual(['House', 'plan']);
		expect(replica.note('new')!.tags).toEqual(['house/roof', 'home']);
	});

	it('changes only capitals, and takes off with those inside', async () => {
		const { ws, replica } = sample(rows());
		const capitals = planTagChange(ws, 'house', 'HOUSE');
		expect(capitals).toMatchObject({ to: 'HOUSE', merges: false });
		await doPlan(ws, capitals).done;
		expect(replica.note('new')!.tags).toEqual(['HOUSE/roof', 'home']);
		await doPlan(ws, planTagChange(ws, 'house', '')).done;
		expect(replica.note('new')!.tags).toEqual(['home']);
		expect(replica.note('old')!.tags).toEqual(['plan']);
	});

	it('does not go inside itself, nor past what a tag can hold', () => {
		const { ws } = sample(rows());
		expect(planTagChange(ws, 'house', 'house/old').wrong).toMatch('inside itself');
		expect(planTagChange(ws, 'house', 'two words').wrong).toMatch('letters');
		expect(planTagChange(ws, 'house', 'x'.repeat(97)).wrong).toMatch('longer than 100');
		expect(planTagChange(ws, 'house', 'x'.repeat(95)).wrong).toBe('');
	});
});

describe('which tags there are', () => {
	it('leaves out the trash, a subnotebook in it too, and follows each change', async () => {
		const { ws, replica } = sample([
			{ entity: 'subnotebook', id: 's', values: { name: 'S', deleted_at: null }, clocks: {} },
			note('a', ['house/roof'], { subnotebook_id: 's' }),
			note('b', ['plan']),
			note('c', ['lost'], { deleted_at: '2026-12-01T00:00:00Z' })
		]);
		const names = () => [...replica.tags().keys()].sort();
		expect(names()).toEqual(['house', 'house/roof', 'plan']);
		const before = replica.tags();
		await engine.mutate(ws, 'note', 'b', { title: 'Typing does not count them again' });
		expect(replica.tags()).toBe(before);
		await engine.mutate(ws, 'note', 'c', { deleted_at: null });
		expect(names()).toContain('lost');
		await engine.mutate(ws, 'subnotebook', 's', { deleted_at: '2026-12-02T00:00:00Z' });
		expect(names()).toEqual(['lost', 'plan']);
		await engine.mutate(ws, 'note', 'a', { subnotebook_id: null });
		expect(names()).toEqual(['house', 'house/roof', 'lost', 'plan']);
	});

	it('counts 500 of them on 5,000 notes well within a frame or two', () => {
		const { replica } = sample(
			[...Array(5000)].map((_, i) => note(`n${i}`, [`a${i % 20}/b${i % 500}`, `c${i % 7}`]))
		);
		const start = performance.now();
		expect(replica.tags().size).toBe(20 + 500 + 7);
		// Some 15 ms here; the room is for a busy machine.
		expect(performance.now() - start).toBeLessThan(250);
	});
});

it("a device's copy from before there were tags opens with none, and its unsent edits go as they are", async () => {
	const ws = 'w1';
	offline = true;
	await local.rows.bulkPut([{ ...note('n', undefined, { title: 'Hose' }), ws }]);
	const edit: Op = {
		opId: 'before',
		hlc: '1790000100000-0000-d',
		entity: 'note',
		id: 'n',
		fields: { title: 'Garden hose', aliases: ['pipe'] },
		was: { aliases: [] }
	};
	await local.outbox.add({ ws, op: edit, schema: 1, user: 'ada' });
	await local.meta.put({ ws, seq: 0, epoch: 'e' });
	engine.user = 'ada';
	await engine.start([ws]);
	await vi.waitFor(() => expect(engine.replica(ws)?.note('n')).toBeTruthy());
	expect(engine.replica(ws)!.note('n')!.tags).toEqual([]);

	const step = setTag(ws, ['n'], 'house', true);
	await step.done;
	expect(engine.replica(ws)!.note('n')!.tags).toEqual(['house']);
	await step.undo();
	expect(engine.replica(ws)!.note('n')!.tags).toEqual([]);

	offline = false;
	await engine.flush();
	await vi.waitFor(() => expect(pushes).toHaveLength(3));
	expect(pushes[0]).toEqual(edit);
	expect(pushes.slice(1).map((op) => [op.fields, op.was])).toEqual([
		[{ tags: ['house'] }, { tags: [] }],
		[{ tags: [] }, { tags: ['house'] }]
	]);
	engine.stop();
	await wipeLocal();
});

it('says what of a change the server did not take', async () => {
	const ws = 'w';
	const many = [...Array(49)].map((_, i) => `t${i}`);
	const rows = [note('a', ['house', 'b']), note('b', ['house']), template('repair', many)];
	await local.rows.bulkPut(rows.map((r) => ({ ...r, ws })));
	await local.meta.put({ ws, seq: 0, epoch: 'e' });
	engine.user = 'ada';
	await engine.start([ws]);
	const replica = engine.replica(ws)!;

	const message = "A note has 50 tags at most, so 1 of the template's tags was left out.";
	answer = () => ({ message });
	expect(tagsLeftOut(ws, 'a', replica.template('repair')!)).toBe(1);
	expect(tagsLeftOut(ws, 'b', replica.template('repair')!)).toBe(0);
	await setNoteTemplate(ws, 'b', replica.template('repair')!);
	await engine.flush();
	expect(toasts.items.map((t) => t.message)).toEqual([message]);
	expect(replica.note('b')!.templateId).toBe('repair');

	const locked = note('b', ['house', ...many]);
	const row = { entity: 'note', id: 'b', seq: 2, fields: locked.values, clocks: locked.clocks };
	answer = (op) =>
		op.id === 'b' ? { status: 'rejected', message: 'This note is locked.', row } : {};
	const step = doPlan(ws, planTagChange(ws, 'house', 'home'));
	await step.done;
	expect(replica.note('b')!.tags).toContain('home');
	expect([step.changed, step.refused()]).toEqual([2, 0]);
	await engine.flush();
	expect(replica.note('b')!.tags).toContain('house');
	expect([step.changed, step.refused()]).toEqual([2, 1]);
	engine.stop();
	for (const t of [...toasts.items]) toasts.dismiss(t.id);
	await wipeLocal();
});
