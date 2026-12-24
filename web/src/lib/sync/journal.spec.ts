import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	clear,
	done,
	dropEdits,
	edits,
	hand,
	keep,
	merge,
	unfinished,
	type Entry
} from './journal';
import type { Row } from './replica.svelte';
import { testStorage } from './testStorage';

const entry = (key: string): Entry => ({
	key,
	ws: 'w1',
	ops: [{ opId: key, entity: 'note', id: 'p1', hlc: 'h2', fields: { title: 'B' } }],
	rows: [{ entity: 'note', id: 'p1', values: { title: 'B' }, clocks: { title: 'h2' } }],
	schema: 1
});

const keys = () => unfinished().map((e) => e.key);

describe('the journal', () => {
	const stored = new Map<string, string>();
	beforeEach(() => {
		stored.clear();
		vi.stubGlobal('localStorage', testStorage(stored));
	});
	afterEach(() => vi.unstubAllGlobals());

	it('keeps edits until IndexedDB has them', () => {
		expect(keep(entry('a'))).toBe(true);
		expect(keep(entry('b'))).toBe(true);
		done('a');
		expect(unfinished().map((e) => e.key)).toEqual(['b']);
		done('b');
		expect(unfinished()).toEqual([]);
		expect(stored.size).toBe(0);
	});

	it('forgets the edits it is told to, or everything it has', () => {
		stored.set('preston.other', 'stays');
		for (const key of ['a', 'b', 'c']) keep(entry(key));
		dropEdits(new Set(['b']));
		expect(keys()).toEqual(['a', 'c']);
		clear();
		expect([...stored.keys()]).toEqual(['preston.other']);
	});

	it('leaves out what is damaged, which would stop the app each time it starts', () => {
		const good = entry('a');
		const bad = [
			{ ...good, ops: [null] },
			{ ...good, ops: [{}] },
			{ ...good, rows: [null] },
			{ ...good, rows: [{ id: 's1' }] },
			{ ...good, ops: {} },
			null
		];
		for (const [i, e] of bad.entries())
			stored.set(`preston.journal/${i}`, JSON.stringify(e && { ...e, key: String(i) }));
		stored.set('preston.journal', JSON.stringify(bad));
		keep(good);
		expect(keys()).toEqual(['a']);
		expect(edits()).toHaveLength(1);
	});

	it('gives them in the order made, whatever the clock and the browser do', () => {
		vi.useFakeTimers();
		try {
			vi.setSystemTime('2026-12-24T10:00:00Z');
			keep(entry('z'));
			keep(entry('m'));
			vi.setSystemTime('2026-12-24T09:00:00Z');
			keep(entry('a'));
			vi.setSystemTime('2026-12-24T10:00:01Z');
			keep(entry('b'));
			// Written again last, in another window's hands.
			hand('', 'other', new Set(['z']));
			expect(keys()).toEqual(['z', 'm', 'a', 'b']);
		} finally {
			vi.useRealTimers();
		}
	});

	it('comes after what another window kept, with a clock that was ahead', () => {
		const ahead = { ...entry('x'), at: (Date.now() + 3_600_000) * 1000 };
		stored.set('preston.journal/x', JSON.stringify(ahead));
		expect(keys()).toEqual(['x']);
		keep(entry('a'));
		expect(keys()).toEqual(['x', 'a']);
	});

	it("never touches another window's, whatever this one has seen of it", () => {
		// A window hears a moment late of what another one wrote: this is that moment.
		const late = new Map<string, string>();
		const other = testStorage(late);
		keep({ ...entry('mine'), by: 'me' });
		vi.stubGlobal('localStorage', {
			...other,
			get length() {
				return other.length;
			},
			setItem: (k: string, v: string) => (late.set(k, v), stored.set(k, v)),
			removeItem: (k: string) => (late.delete(k), stored.delete(k))
		});
		keep({ ...entry('hers'), by: 'she' });
		hand('she', '');
		done('hers');
		dropEdits(new Set(['hers']));
		clear();
		vi.stubGlobal('localStorage', testStorage(stored));
		expect(unfinished().map((e) => [e.key, e.by])).toEqual([['mine', 'me']]);
	});

	describe('beside the one list of a version before', () => {
		const list = (...all: Entry[]) => stored.set('preston.journal', JSON.stringify(all));
		const listed = () =>
			(JSON.parse(stored.get('preston.journal') ?? '[]') as Entry[]).map((e) => e.key);

		it('has what that left first, and clears it one by one', () => {
			keep(entry('new'));
			list(entry('z'), entry('a'));
			expect(keys()).toEqual(['z', 'a', 'new']);
			expect(edits().map((e) => e.op.opId)).toEqual(['z', 'a', 'new']);
			done('z');
			expect(listed()).toEqual(['a']);
			done('new');
			expect(keys()).toEqual(['a']);
			done('a');
			expect(stored.size).toBe(0);
		});

		it('writes nothing there of its own, nor the list again for nothing', () => {
			list(entry('a'));
			const setItem = vi.spyOn(localStorage, 'setItem');
			keep(entry('b'));
			done('b');
			hand('nobody', '');
			expect(setItem.mock.calls.map(([k]) => k)).toEqual(['preston.journal/b']);
			expect(listed()).toEqual(['a']);
		});

		it('takes it over, and forgets it, as its own', () => {
			list(entry('a'), entry('b'));
			hand('', 'me', new Set(['a']));
			expect(unfinished().map((e) => e.by)).toEqual(['me', undefined]);
			dropEdits(new Set(['a']));
			expect(listed()).toEqual(['b']);
			clear();
			expect(stored.size).toBe(0);
		});
	});

	it('says when it could not keep an edit, and reads nothing from junk', () => {
		vi.stubGlobal('localStorage', {
			length: 1,
			key: () => 'preston.journal/a',
			getItem: () => 'not json',
			setItem: () => {
				throw new Error('quota');
			},
			removeItem: () => {}
		});
		expect(keep(entry('a'))).toBe(false);
		expect(unfinished()).toEqual([]);
	});

	it('merges a kept row so a later write to a field stays', () => {
		const later: Row = {
			entity: 'note',
			id: 'p1',
			values: { title: 'C', body: 'n' },
			clocks: { title: 'h3', body: 'h1' }
		};
		const kept: Row = {
			entity: 'note',
			id: 'p1',
			values: { title: 'B', body: 'm' },
			clocks: { title: 'h2', body: 'h2' }
		};
		expect(merge(later, kept).values).toEqual({ title: 'C', body: 'm' });
		expect(merge(undefined, kept)).toBe(kept);
	});
});
