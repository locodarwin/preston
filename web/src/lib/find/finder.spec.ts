import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { FRAGMENT } from '../sync/liveBody';
import type { Filter } from './match';

const { engine } = await import('../sync/engine.svelte');
const { find, excerptOf, peopleIn, placesIn, readAhead, wordsOf } = await import('./finder');
const { parseQuery } = await import('./query');
type Hit = import('./finder').Hit;
type Row = import('../sync/replica.svelte').Row;

let ws = '';
let n = 0;
const clock = (at: number, device = 'other') => `${String(at).padStart(13, '0')}-0000-${device}`;
const note = (id: string, values: Record<string, unknown>, at = ++n * 1000): Row => {
	const all = {
		subnotebook_id: 'garden',
		created_by: 'ann',
		title: '',
		body: '',
		aliases: [],
		tags: [],
		deleted_at: null,
		...values
	};
	return {
		entity: 'note',
		id,
		values: all,
		clocks: Object.fromEntries(Object.keys(all).map((k) => [k, clock(at)]))
	} as Row;
};
const other = (entity: string, id: string, values: Record<string, unknown>, at = 1): Row =>
	({
		entity,
		id,
		values: { deleted_at: null, ...values },
		clocks: Object.fromEntries(Object.keys(values).map((k) => [k, clock(at)]))
	}) as Row;
const garden = other('subnotebook', 'garden', { name: 'Garden', sort_key: 'a0' });
const sample = (...rows: Row[]) => engine.sample(ws, [garden, ...rows]);

async function search(typed: string, filters: Filter[] = []): Promise<Hit[]> {
	let last: Hit[] = [];
	const asked = { terms: parseQuery(typed), filters };
	await find(ws, asked, (hits) => (last = hits), new AbortController().signal);
	return last;
}
const ids = async (typed: string, filters?: Filter[]) =>
	(await search(typed, filters)).map((h) => h.id);

beforeEach(() => (ws = `find-${Math.random()}`));
afterEach(() => {
	engine.dropSample(ws);
	vi.useRealTimers();
});

describe('search on this device', () => {
	it('gives the best first, then the newest', async () => {
		sample(
			note('text', { title: 'Order', body: 'For the frame.' }),
			note('older', { title: 'Old frame' }),
			note('newer', { title: 'New frame' }),
			note('same', { title: 'Frame' })
		);
		expect(await ids('frame')).toEqual(['same', 'newer', 'older', 'text']);
		expect(await ids('')).toEqual(['same', 'newer', 'older', 'text']);
	});

	it('looks in fields and tags, but not in what a link or a picture names', async () => {
		sample(
			note('a', { title: 'A', tags: ['house/roof'] }),
			note('b', { title: 'B' }),
			other('note_field', 'f', { note_id: 'b', name: 'Phone', kind: 'short_text', value: '0147' }),
			other('note_field', 'g', { note_id: 'b', name: 'See', kind: 'link', value: 'secret-id' })
		);
		expect(await ids('0147')).toEqual(['b']);
		expect(await ids('phone')).toEqual(['b']);
		expect(await ids('secret')).toEqual([]);
		expect(await ids('roof')).toEqual(['a']);
		expect(await ids('tag:house')).toEqual(['a']);
	});

	it('leaves out the trash, and a subnotebook in it', async () => {
		sample(
			note('live', { title: 'Wren' }),
			note('gone', { title: 'Wren', deleted_at: '2026-01-01T00:00:00Z' }),
			note('along', { title: 'Wren', subnotebook_id: 'shed' }),
			other('subnotebook', 'shed', {
				name: 'Shed',
				sort_key: 'a1',
				deleted_at: '2026-01-01T00:00:00Z'
			})
		);
		expect(await ids('wren')).toEqual(['live']);
		expect(await ids('in:shed')).toEqual([]);
		expect(placesIn(engine.replica(ws)!).map((p) => p.name)).toEqual(['Garden']);
	});

	it('reads a note again once it changes, or a field of it', async () => {
		const replica = sample(
			note('a', { title: 'A', body: 'The wren.' }),
			other('note_field', 'f', { note_id: 'a', name: 'Is', kind: 'short_text', value: 'here' })
		);
		expect(await ids('wren')).toEqual(['a']);
		replica.remote('note', 'a', { body: 'The heron.' }, { body: clock(n * 1000 + 9) });
		expect(await ids('wren')).toEqual([]);
		expect(await ids('heron')).toEqual(['a']);
		replica.remote('note_field', 'f', { value: 'there' }, { value: clock(9) });
		expect(await ids('there')).toEqual(['a']);
	});

	it('gives no note that went while it was looking', async () => {
		const replica = sample(
			...Array.from({ length: 50 }, (_, i) => note(`n${i}`, { title: 'Wren' }))
		);
		// It takes longer than one stretch.
		let now = 0;
		const spy = vi.spyOn(performance, 'now').mockImplementation(() => (now += 5));
		let last: Hit[] = [];
		let turns = 0;
		vi.stubGlobal('scheduler', {
			yield: async () => {
				if (++turns === 3)
					replica.remote(
						'note',
						'n0',
						{ deleted_at: '2026-01-01T00:00:00Z' },
						{ deleted_at: clock(9e12) }
					);
			}
		});
		const seen: string[][] = [];
		await find(
			ws,
			{ terms: parseQuery('wren'), filters: [] },
			(hits) => {
				last = hits;
				seen.push(hits.map((h) => h.id));
			},
			new AbortController().signal
		);
		spy.mockRestore();
		vi.unstubAllGlobals();
		expect(turns).toBeGreaterThan(3);
		expect(last).toHaveLength(49);
		expect(seen.slice(1).flat()).not.toContain('n0');
	});

	it('stops when nobody waits for it', async () => {
		sample(...Array.from({ length: 50 }, (_, i) => note(`n${i}`, { title: 'Wren' })));
		const spy = vi.spyOn(performance, 'now').mockImplementation(() => (n += 50));
		const stop = new AbortController();
		const onfound = vi.fn();
		const looking = find(ws, { terms: parseQuery('wren'), filters: [] }, onfound, stop.signal);
		stop.abort();
		await looking;
		spy.mockRestore();
		expect(onfound).not.toHaveBeenCalled();
	});

	it('reads what was typed here and is not in the text yet', async () => {
		const doc = new Y.Doc();
		const p = new Y.XmlElement('paragraph');
		doc.getXmlFragment(FRAGMENT).insert(0, [p]);
		p.insert(0, [new Y.XmlText('The heron came.')]);
		const data = btoa(String.fromCharCode(...Y.encodeStateAsUpdate(doc)));
		const typed = (at: number, device: string) => ({
			...other('note_update', 'u', { note_id: 'a', data }),
			clocks: { note_id: clock(at, device), data: clock(at, device) }
		});
		const replica = sample(note('a', { title: 'A', body: 'Old.' }, 50), typed(60, engine.device));
		expect(await ids('heron')).toEqual(['a']);
		expect(await ids('old')).toEqual([]);
		expect(excerptOf(replica, replica.get('note', 'a')!, ['heron'])).toContainEqual({
			text: 'heron',
			hit: true
		});
		// The server has written it since.
		replica.remote('note', 'a', { body: 'The heron came. And went.' }, { body: clock(70) });
		expect(await ids('went')).toEqual(['a']);
	});

	it('narrows by what is picked', async () => {
		const day = (d: number) => new Date(2026, 4, d, 12).getTime();
		sample(
			note(
				'a',
				{ title: 'A', created_by: 'ann', changed_by: 'ben', tags: ['plan/spring'] },
				day(3)
			),
			note('b', { title: 'B', subnotebook_id: null }, day(5))
		);
		expect(await ids('', [{ kind: 'in', id: 'garden' }])).toEqual(['a']);
		expect(await ids('', [{ kind: 'in', id: null }])).toEqual(['b']);
		expect(await ids('', [{ kind: 'in', id: 'elsewhere' }])).toEqual([]);
		expect(await ids('', [{ kind: 'tag', tag: 'Plan' }])).toEqual(['a']);
		expect(await ids('', [{ kind: 'by', id: 'ben' }])).toEqual(['a']);
		expect(await ids('', [{ kind: 'by', id: 'ann' }])).toEqual(['b', 'a']);
		const on = 'changed' as const;
		const range = (from: string | null, to: string | null) =>
			ids('', [{ kind: 'date', on, from, to }]);
		expect(await range('2026-05-04', null)).toEqual(['b']);
		expect(await range(null, '2026-05-03')).toEqual(['a']);
		expect(await range('2026-05-03', '2026-05-05')).toEqual(['b', 'a']);
		// From a later version: it can't tell, so it finds nothing rather than too much.
		expect(await ids('', [{ kind: 'shape' } as unknown as Filter])).toEqual([]);
		expect(
			peopleIn(ws, engine.replica(ws)!)
				.map((p) => p.id)
				.sort()
		).toEqual(['ann', 'ben']);
	});

	it('reads ahead, and that changes nothing it finds', async () => {
		sample(note('a', { title: 'A', body: 'The wren.' }));
		await readAhead(ws, new AbortController().signal);
		expect(await ids('wren')).toEqual(['a']);
	});

	it('shows the text, else the field or the other name, else how it starts', async () => {
		const replica = sample(
			note('a', { title: 'A', body: '# Start\n\nThe **wren** sang.', aliases: ['Troglodytes'] }),
			other('note_field', 'f', { note_id: 'a', name: 'Phone', kind: 'short_text', value: '0147' }),
			note('b', { body: 'The first line.\n\nThe next.' })
		);
		const say = (id: string, typed: string) =>
			excerptOf(replica, replica.get('note', id)!, wordsOf(parseQuery(typed)))
				.map((p) => (p.hit ? `[${p.text}]` : p.text))
				.join('');
		expect(say('a', 'wren')).toBe('The [wren] sang.');
		expect(say('a', '0147')).toBe('Phone: [0147]');
		expect(say('a', 'troglo')).toBe('[Troglo]dytes');
		expect(say('a', 'tag:x')).toBe('Start');
		// It is called by its first line, which is not said twice.
		expect(say('b', '')).toBe('The next.');
	});
});
