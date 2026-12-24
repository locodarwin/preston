// Tags on this device: put on, taken off and changed everywhere, each one step to undo, on
// the notes this person can change and no others; and a copy of a notebook from before
// there were tags.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Values } from './entities';
import type { Op, Row } from './replica.svelte';

let pushes: Op[] = [];
let offline = false;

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
				return { results: body.ops.map((op) => ({ opId: op.opId, status: 'applied' })) };
			}
		}
	};
});

const { engine } = await import('./engine.svelte');
const { local, wipeLocal } = await import('./db');
const { hasOnlyText } = await import('./blankNotes');
const { asWritten, doPlan, planTagChange, setTag } = await import('./tags');

let made = 0;
/** A note as this device has stored it, the first given the oldest. */
function note(id: string, tags: string[] | undefined, extra: Values = {}): Row {
	const values: Values = { title: id, body: '', created_by: 'ada', deleted_at: null, ...extra };
	if (tags) values.tags = tags;
	const at = `${1_790_000_000_000 + made++}-0000-s`;
	const clocks = Object.fromEntries(Object.keys(values).map((k) => [k, at]));
	return { entity: 'note', id, values, clocks };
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

it('a note that has only a tag is not let go of as a blank one', () => {
	const { ws } = sample([note('a', ['house'], { title: '' }), note('b', [], { title: '' })]);
	expect(hasOnlyText(ws, 'a')).toBe(false);
	expect(hasOnlyText(ws, 'b')).toBe(true);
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
