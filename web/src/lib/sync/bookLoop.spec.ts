// The random histories of manuscript/harness/wander.ts with one of the two
// people on the app's own engine: what they type goes through ProjectBook, the
// replica and the outbox, and what the other does comes back in a pull. The
// other is in memory, and a stand-in for the server passes rows between them.
// For longer, by hand:
//   STRESS=60 FROM=0 npx vitest run --silent=false src/lib/sync/bookLoop.spec.ts
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	firstBook,
	keeping,
	loop,
	openSide,
	together,
	type World
} from '../manuscript/harness/wander';
import { Hub, type MemorySource } from '../manuscript/memory';
import { random } from '../manuscript/sample';
import type { Op } from './replica.svelte';

type Log = (typeof Hub.prototype)['log'][number];
type Row = { entity: string; id: string; fields: Op['fields']; clocks: Record<string, string> };

let draw: () => number = Math.random;
let hub: Hub;
let changes: Row[] = [];
let taken = 0;
let offline = false;
const REAL = 'real';

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('../uuid', () => ({
	uuid: () => {
		const hex = Array.from({ length: 4 }, () =>
			Math.floor(draw() * 2 ** 32)
				.toString(16)
				.padStart(8, '0')
		).join('');
		return hex.replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12})$/, '$1-$2-4$3-8$4-$5');
	}
}));
vi.mock('./book/sectionDoc', async (actual) => {
	const real = await actual<typeof import('./book/sectionDoc')>();
	return {
		...real,
		SectionDoc: class extends real.SectionDoc {
			constructor(...args: ConstructorParameters<typeof real.SectionDoc>) {
				super(...args);
				this.ydoc.clientID = Math.floor(draw() * 2 ** 32);
			}
		}
	};
});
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
				rows();
				const after = o.params.query?.after ?? 0;
				return { seq: changes.length, more: false, changes: changes.slice(after) };
			},
			POST: async (_: string, { body }: { body: { ops: Op[] } }) => {
				reach();
				send(body.ops);
				return { results: body.ops.map((op) => ({ opId: op.opId, status: 'applied' })) };
			}
		}
	};
});

const { engine } = await import('./engine.svelte');
const { wipeLocal } = await import('./db');
const { toBase64, fromBase64 } = await import('./docs');
const { ProjectBook } = await import('./bookSource.svelte');
const { createProject } = await import('./data');

// Between the two: a section's fields by their names in a row and in memory,
// and clocks, which sort alike in both.
const NAMES = {
	parent_id: 'parentId',
	kind: 'kind',
	role: 'role',
	title: 'title',
	numbered: 'numbered',
	included: 'included',
	sort_key: 'sortKey',
	deleted_at: 'trashed'
} as Record<string, string>;
const TICKS = 0x10000;

/** What the engine sends, handed to the other. */
function send(ops: Op[]) {
	const out: (Log['ops'][number] & { row?: string })[] = [];
	for (const op of ops) {
		const [ms, counter, ...by] = op.hlc.split('-');
		if (op.entity === 'section') {
			const fields = Object.entries(op.fields)
				.filter(([k]) => NAMES[k])
				.map(([k, v]) => [NAMES[k], k === 'deleted_at' ? (v ?? '') : v]);
			const stamp: [number, string] = [Number(ms) * TICKS + parseInt(counter, 16), by.join('-')];
			out.push({ kind: 'row', id: op.id, fields: Object.fromEntries(fields), stamp });
		} else if (op.entity === 'section_update') {
			const { section_id, data } = op.fields as Record<string, string>;
			out.push({ kind: 'text', id: section_id, update: fromBase64(data), row: op.id });
		}
	}
	hub.log.push({ from: REAL, author: 'anna', ops: out, seen: taken });
	hub.pass();
}

/** What everyone has sent, as rows of the library. */
function rows() {
	for (; taken < hub.log.length; taken++)
		for (const op of hub.log[taken].ops as (Log['ops'][number] & { row?: string })[]) {
			if (op.kind === 'text') {
				const fields = { section_id: op.id, data: toBase64(op.update), deleted_at: null };
				const id = op.row ?? `text-${changes.length}`;
				const at = `${String(1000 + taken).padStart(13, '0')}-0000-text`;
				const clocks = { section_id: at, data: at, deleted_at: at };
				changes.push({ entity: 'section_update', id, fields, clocks });
				continue;
			}
			const [clock, by] = op.stamp;
			const ms = String(Math.floor(clock / TICKS)).padStart(13, '0');
			const at = `${ms}-${(clock % TICKS).toString(16).padStart(4, '0')}-${by}`;
			const had = op.fields as Record<string, unknown>;
			const fields: Record<string, unknown> = { project_id: project };
			for (const [k, name] of Object.entries(NAMES))
				if (name in had) fields[k] = name === 'trashed' ? had[name] || null : had[name];
			const clocks = Object.fromEntries(Object.keys(fields).map((k) => [k, at]));
			changes.push({ entity: 'section', id: op.id, fields: fields as Op['fields'], clocks });
		}
}

const ws = 'w1';
let project = '';
let book: InstanceType<typeof ProjectBook> | null = null;

async function withEngine(seed: number): Promise<World> {
	stubPage();
	book?.close();
	engine.stop();
	await wipeLocal();
	draw = random(seed ^ 0xe49);
	hub = new Hub('en-US', random(seed ^ 0x5eed));
	changes = [];
	taken = 0;
	offline = false;
	engine.user = 'anna';
	await engine.start([ws]);
	project = await createProject(ws, { name: 'Low Water', type: 'novel' });
	const sync = async () => {
		if (offline) return;
		book?.save();
		await engine.flush();
		await engine.pull(ws);
		// Svelte's effects don't run here, so what they do is done by hand.
		book?.follow();
		if (engine.pending) throw new Error(`${engine.pending} edits not sent`);
	};
	book = null;
	await sync();
	firstBook(hub);
	await sync();
	const real = new ProjectBook(ws, project);
	book = real;
	// The editor must see that there is no page here.
	vi.stubGlobal('document', undefined);
	const a = await openSide(real, 'anna');
	const b = await openSide(hub.join({ id: 'ben', name: 'ben', color: 'red' }), 'ben');
	return {
		a,
		b,
		pass: sync,
		async turn(who, on) {
			if (who === b) {
				const source = b.source as MemorySource;
				if (source.online !== on) source.online = on;
			} else {
				offline = !on;
			}
			await sync();
		}
	};
}

function stubPage() {
	const quiet = { addEventListener: () => {}, removeEventListener: () => {} };
	vi.stubGlobal('window', quiet);
	vi.stubGlobal('document', quiet);
}

beforeEach(() => {
	stubPage();
	vi.stubGlobal('location', { protocol: 'http:', host: 'localhost' });
	vi.stubGlobal(
		'WebSocket',
		class {
			static OPEN = 1;
			readyState = 0;
			close() {}
		}
	);
	// Small, so that a clock fits in a number, and never the same twice.
	let now = 1_000_000;
	vi.spyOn(Date, 'now').mockImplementation(() => ++now);
	vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
	book?.close();
	book = null;
	engine.stop();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

const kinds = {
	keeping: (seed: number) => keeping(seed, 12, withEngine),
	together: (seed: number) => together(seed, 300, withEngine)
};
const names = Object.keys(kinds) as (keyof typeof kinds)[];
const seconds = Number(process.env.STRESS ?? 0);
const from = Number(process.env.FROM ?? 0);

describe('one on the engine and one elsewhere, offline and on', () => {
	it.each(names.flatMap((name) => [1, 2, 3, 5].map((seed) => [name, seed] as const)))(
		'%s (seed %i)',
		async (name, seed) => {
			const run = await kinds[name](seed);
			expect(run.wrong).toBeNull();
			expect(run.words).toBeGreaterThan(50);
		},
		60_000
	);
});

describe.runIf(seconds > 0)('the same, for a while', () => {
	it.each(names)(
		'%s',
		async (name) => expect(await loop(name, kinds[name], { seconds, from })).toHaveLength(0),
		seconds * 1000 + 30_000
	);
});
