import { describe, expect, it } from 'vitest';
import { Clock } from './hlc';
import { Replica } from './replica.svelte';

function replica() {
	return new Replica('ws', new Clock('me'));
}

describe('Replica', () => {
	it('creates rows with every default field', () => {
		const r = replica();
		const op = r.local('note', 'g1', { title: 'Hello', sort_key: 'a0' });
		const row = r.get('note', 'g1')!;
		expect(row.values).toMatchObject({ title: 'Hello', body: '', deleted_at: null });
		expect(row.clocks.title).toBe(op.hlc);
		expect(row.clocks.body).toBeUndefined();
	});

	it('takes NULs out of text before it is kept or sent', () => {
		const r = replica();
		const op = r.local('note', 'g1', { title: 'Hel\0lo', body: '\0a\0b', sort_key: 'a0' });
		expect(r.get('note', 'g1')!.values).toMatchObject({ title: 'Hello', body: 'ab' });
		expect(op.fields).toMatchObject({ title: 'Hello', body: 'ab' });
	});

	it('keeps a newer local field when an older one arrives', () => {
		const r = replica();
		r.local('note', 'g1', { title: 'Mine', sort_key: 'a0' });
		const changed = r.remote('note', 'g1', { title: 'Theirs' }, { title: '0000000000001-0000-x' });
		expect(changed).toBeUndefined();
		expect(r.get('note', 'g1')!.values.title).toBe('Mine');
	});

	it('takes a newer remote field and moves its clock past it', () => {
		const r = replica();
		r.local('note', 'g1', { title: 'Mine', sort_key: 'a0' });
		const future = '9999999999999-0000-x';
		r.remote('note', 'g1', { title: 'Theirs' }, { title: future });
		expect(r.get('note', 'g1')!.values.title).toBe('Theirs');
		const next = r.local('note', 'g1', { title: 'Again' });
		expect(next.hlc > future).toBe(true);
	});

	it('reverts a rejected edit to the server copy', () => {
		const r = replica();
		r.remote(
			'note',
			'g1',
			{ title: 'Ok', sort_key: 'a0' },
			{ title: '0000000000001-0000-s', sort_key: '0000000000001-0000-s' }
		);
		const op = r.local('note', 'g1', { title: '' });
		r.revert(op, {
			entity: 'note',
			id: 'g1',
			fields: { title: 'Ok' },
			clocks: { title: '0000000000001-0000-s' }
		});
		expect(r.get('note', 'g1')!.values.title).toBe('Ok');
	});

	it('drops a rejected new row the server never had', () => {
		const r = replica();
		const op = r.local('note', 'g1', { title: 'Nope', sort_key: 'a0' });
		expect(r.revert(op, undefined)).toBeNull();
		expect(r.get('note', 'g1')).toBeUndefined();
	});

	it('hides deleted and archived rows from its views', () => {
		const r = replica();
		const at = '2026-10-28T00:00:00Z';
		r.local('subnotebook', 'p1', { name: 'One', sort_key: 'a0' });
		r.local('subnotebook', 'p2', { name: 'Two', sort_key: 'a1', archived_at: at });
		r.local('subnotebook', 'p3', { name: 'Three', sort_key: 'a2', deleted_at: at });
		r.local('note', 'g1', { subnotebook_id: 'p1', title: 'Here', sort_key: 'a0' });
		r.local('note', 'g2', { subnotebook_id: 'p1', title: 'Gone', sort_key: 'a1', deleted_at: at });
		expect(r.subnotebooks().map((p) => p.name)).toEqual(['One']);
		expect(r.archivedSubnotebooks().map((p) => p.name)).toEqual(['Two']);
		expect(r.subnotebook('p3')).toBeUndefined();
		// Its own note can still say it is in the trash.
		expect(r.anySubnotebook('p3')?.deletedAt).toBeTruthy();
		expect(r.anySubnotebook('nowhere')).toBeUndefined();
		expect(r.notes('p1').map((p) => p.title)).toEqual(['Here']);
		expect(r.everyNote('p1').map((p) => p.title)).toEqual(['Here', 'Gone']);
		expect(r.noteCount('p1')).toBe(1);
	});

	it('reads a value it does not know as the default, as a newer app may send one', () => {
		const r = replica();
		const clock = '0000000000001-0000-s';
		r.remote('subnotebook', 'p1', { private: 'yes', color: 7 }, { private: clock, color: clock });
		expect(r.subnotebook('p1')).toMatchObject({ private: false, color: 'blue', name: '' });
		r.remote('note', 'g1', { aliases: 'x', title: null }, { aliases: clock, title: clock });
		expect(r.note('g1')).toMatchObject({ aliases: [], title: '', subnotebookId: null });
		r.remote('note_field', 'f1', { kind: 'sound' }, { kind: clock });
		r.remote('note_field', 'f1', { note_id: 'g1' }, { note_id: clock });
		expect(r.noteFields('g1')[0].kind).toBe('short_text');
	});

	it('lists what is unfiled newest first, by when each was made', () => {
		const r = replica();
		const clock = (ms: number) => `${String(ms).padStart(13, '0')}-0000-x`;
		for (const [id, ms] of [
			['old', 1000],
			['new', 3000],
			['middle', 2000]
		] as const)
			r.remote(
				'note',
				id,
				{ unfiled_by: 'me', created_by: 'me', title: id },
				{ unfiled_by: clock(9000), created_by: clock(ms), title: clock(5000 - ms) }
			);
		r.local('note', 'filed', { subnotebook_id: 'p1', created_by: 'me' });
		expect(r.unfiled().map((p) => p.id)).toEqual(['new', 'middle', 'old']);
		expect(r.note('old')?.createdAt).toBe(new Date(1000).toISOString());
		expect(r.noteCount(null)).toBe(3);
	});

	it('knows when a note was last changed, by what was typed in it too', () => {
		const r = replica();
		const clock = (ms: number) => `${String(ms).padStart(13, '0')}-0000-x`;
		r.remote('note', 'g1', { title: 'One' }, { title: clock(1000) });
		expect(r.noteEdited('g1')).toBe(new Date(1000).toISOString());
		r.remote('note_field', 'f1', { note_id: 'g1' }, { note_id: clock(2000) });
		expect(r.noteEdited('g1')).toBe(new Date(2000).toISOString());
		r.remote('note_update', 'u1', { note_id: 'g1', data: '' }, { note_id: clock(3000) });
		expect(r.noteEdited('g1')).toBe(new Date(3000).toISOString());
	});

	it('keeps its indexes in step as rows move, go and come back', () => {
		const r = replica();
		const note = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
		const body = `See [the hose](/notes?note=${note}).`;
		r.local('note', 'a', { subnotebook_id: 'p1', title: 'A', sort_key: 'a0' });
		r.local('note', 'b', { subnotebook_id: 'p1', parent_id: 'a', sort_key: 'a1', body });
		r.local('note', note, { unfiled_by: 'me', title: 'The hose', sort_key: 'a0' });
		r.local('note_update', 'u1', { note_id: note, data: '' });
		const ids = (rows: { id: string }[]) => rows.map((x) => x.id);
		expect(ids(r.notes('p1'))).toEqual(['a', 'b']);
		expect(ids(r.notes(null))).toEqual([note]);
		expect(ids(r.noteUpdates(note))).toEqual(['u1']);
		expect(ids(r.linkedFrom(note))).toEqual(['b']);

		// Moved to another subnotebook, then to Unfiled, and its link taken out.
		const later = '9999999999998-0000-x';
		r.remote(
			'note',
			'b',
			{ subnotebook_id: 'p2', body: '' },
			{ subnotebook_id: later, body: later }
		);
		expect(ids(r.notes('p1'))).toEqual(['a']);
		expect(ids(r.notes('p2'))).toEqual(['b']);
		expect(r.linkedFrom(note)).toEqual([]);
		const last = '9999999999999-0000-x';
		r.remote(
			'note',
			'b',
			{ subnotebook_id: null, unfiled_by: 'me' },
			{ subnotebook_id: last, unfiled_by: last }
		);
		expect(r.notes('p2')).toEqual([]);
		expect(ids(r.notes(null)).sort()).toEqual([note, 'b'].sort());

		// Deleted, then restored.
		r.local('note', 'a', { deleted_at: '2026-11-03T00:00:00Z' });
		expect(r.notes('p1')).toEqual([]);
		r.local('note', 'a', { deleted_at: null });
		expect(ids(r.notes('p1'))).toEqual(['a']);

		// A bootstrap replaces everything, indexes too.
		const values = { title: 'Z', subnotebook_id: 'p1', sort_key: 'a0' };
		r.replaceAll([{ entity: 'note', id: 'z', values, clocks: {} }]);
		expect(ids(r.notes('p1'))).toEqual(['z']);
		expect(r.notes(null)).toEqual([]);
		expect(r.noteUpdates(note)).toEqual([]);
	});

	it('takes a note out with everything on it, and nothing else', () => {
		const r = replica();
		r.local('subnotebook', 'p1', { name: 'House' });
		r.local('note', 'a', { subnotebook_id: 'p1', title: 'Paint' });
		r.local('note', 'b', { subnotebook_id: 'p1', parent_id: 'a', title: 'Under it' });
		const on = { note_id: 'a', deleted_at: null };
		r.local('note_update', 'u', { ...on, data: 'AAA=' });
		r.local('note_thread', 't', on);
		r.local('note_comment', 'c', { ...on, thread_id: 't', deleted_at: '2026-11-03T00:00:00Z' });
		r.local('note_attachment', 'pic', on);
		r.local('note_field', 'f', on);
		r.local('note_drawing', 'd', on);
		r.local('drawing_shape', 's', { ...on, drawing_id: 'd' });
		r.local('note_file', 'l', { ...on, file_id: 'file' });
		r.local('note_update', 'other', { note_id: 'b', data: '' });
		expect(r.takeAway('a').map((x) => x.id)).toEqual(
			expect.arrayContaining(['a', 'u', 't', 'c', 'pic', 'f', 'd', 's', 'l'])
		);
		expect([...r.rows.keys()].sort()).toEqual(['note/b', 'note_update/other', 'subnotebook/p1']);
		expect(r.gone.get('a')?.values.title).toBe('Paint');
		// It shows at the top, its note above being gone.
		expect(r.notes('p1').map((p) => p.id)).toEqual(['b']);

		// And back in sight, it is no longer gone.
		const clock = '9999999999999-0000-x';
		r.remote('note', 'a', { subnotebook_id: 'p1' }, { subnotebook_id: clock });
		expect(r.gone.size).toBe(0);
	});
});
