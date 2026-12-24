import { describe, expect, it } from 'vitest';
import { inOrder, keysBeside } from './noteOrder';
import type { Note } from './sync/entities';

const note = (id: string, sortKey: string, more: Partial<Note> = {}): Note =>
	({ id, sortKey, title: id, body: '', day: null, pinnedAt: null, createdAt: '', ...more }) as Note;
const at = 'x';
const ids = (notes: Note[]) => notes.map((n) => n.id).join(' ');

describe('the order of notes', () => {
	const notes = [
		note('Week 10', 'a0', { createdAt: '2026-01-03' }),
		note('roof', 'a1', { createdAt: '2026-01-01' }),
		note('Week 9', 'a2', { createdAt: '2026-01-02', pinnedAt: at }),
		note('Apples', 'a3', { createdAt: '2026-01-04' })
	];
	const changed = (id: string) => ({ roof: '4', 'Week 10': '2', 'Week 9': '1' })[id] ?? '3';

	it('is by hand, by name, by when they were changed or made, with the pinned ones first', () => {
		expect(ids(inOrder(notes, 'hand', changed))).toBe('Week 9 Week 10 roof Apples');
		expect(ids(inOrder(notes, 'name', changed))).toBe('Week 9 Apples roof Week 10');
		expect(ids(inOrder(notes, 'changed', changed))).toBe('Week 9 roof Apples Week 10');
		expect(ids(inOrder(notes, 'made', changed))).toBe('Week 9 Apples Week 10 roof');
	});

	it('counts in names, and leaves equals in their order by hand', () => {
		const same = [note('b', 'a0', { title: 'Note 10' }), note('c', 'a1', { title: 'note 2' })];
		expect(ids(inOrder([...same, note('a', 'a2', { title: 'Note 2' })], 'name', changed))).toBe(
			'c a b'
		);
	});
});

describe('a note put beside another', () => {
	const list = [
		note('p', 'a0', { pinnedAt: at }),
		note('a', 'a1'),
		note('q', 'a2', { pinnedAt: at }),
		note('b', 'a3')
	];
	const [p, a, q, b] = list;

	it('goes between the notes of its own kind', () => {
		expect(keysBeside(list, b, a, 'before')).toEqual({ before: null, after: 'a1' });
		expect(keysBeside(list, a, b, 'after')).toEqual({ before: 'a3', after: null });
		expect(keysBeside(list, p, q, 'after')).toEqual({ before: 'a2', after: null });
	});

	it('stays with its own kind when dropped among the other', () => {
		expect(keysBeside(list, b, p, 'before')).toEqual({ before: null, after: 'a1' });
		expect(keysBeside(list, p, b, 'after')).toEqual({ before: 'a2', after: null });
	});
});
