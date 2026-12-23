import { describe, expect, it } from 'vitest';
import { Clock } from './hlc';
import { Replica } from './replica.svelte';

function replica() {
	return new Replica('ws', new Clock('me'));
}

describe('Replica', () => {
	it('creates rows with every default field', () => {
		const r = replica();
		const op = r.local('page', 'g1', { title: 'Hello', sort_key: 'a0' });
		const row = r.get('page', 'g1')!;
		expect(row.values).toMatchObject({ title: 'Hello', body: '', deleted_at: null });
		expect(row.clocks.title).toBe(op.hlc);
		expect(row.clocks.body).toBeUndefined();
	});

	it('takes NULs out of text before it is kept or sent', () => {
		const r = replica();
		const op = r.local('page', 'g1', { title: 'Hel\0lo', body: '\0a\0b', sort_key: 'a0' });
		expect(r.get('page', 'g1')!.values).toMatchObject({ title: 'Hello', body: 'ab' });
		expect(op.fields).toMatchObject({ title: 'Hello', body: 'ab' });
	});

	it('keeps a newer local field when an older one arrives', () => {
		const r = replica();
		r.local('page', 'g1', { title: 'Mine', sort_key: 'a0' });
		const changed = r.remote('page', 'g1', { title: 'Theirs' }, { title: '0000000000001-0000-x' });
		expect(changed).toBeUndefined();
		expect(r.get('page', 'g1')!.values.title).toBe('Mine');
	});

	it('takes a newer remote field and moves its clock past it', () => {
		const r = replica();
		r.local('page', 'g1', { title: 'Mine', sort_key: 'a0' });
		const future = '9999999999999-0000-x';
		r.remote('page', 'g1', { title: 'Theirs' }, { title: future });
		expect(r.get('page', 'g1')!.values.title).toBe('Theirs');
		const next = r.local('page', 'g1', { title: 'Again' });
		expect(next.hlc > future).toBe(true);
	});

	it('reverts a rejected edit to the server copy', () => {
		const r = replica();
		r.remote(
			'page',
			'g1',
			{ title: 'Ok', sort_key: 'a0' },
			{ title: '0000000000001-0000-s', sort_key: '0000000000001-0000-s' }
		);
		const op = r.local('page', 'g1', { title: '' });
		r.revert(op, {
			entity: 'page',
			id: 'g1',
			fields: { title: 'Ok' },
			clocks: { title: '0000000000001-0000-s' }
		});
		expect(r.get('page', 'g1')!.values.title).toBe('Ok');
	});

	it('drops a rejected new row the server never had', () => {
		const r = replica();
		const op = r.local('page', 'g1', { title: 'Nope', sort_key: 'a0' });
		expect(r.revert(op, undefined)).toBeNull();
		expect(r.get('page', 'g1')).toBeUndefined();
	});

	it('hides deleted and archived rows from its views', () => {
		const r = replica();
		const at = '2026-10-28T00:00:00Z';
		r.local('project', 'p1', { name: 'One', sort_key: 'a0' });
		r.local('project', 'p2', { name: 'Two', sort_key: 'a1', archived_at: at });
		r.local('project', 'p3', { name: 'Three', sort_key: 'a2', deleted_at: at });
		r.local('page', 'g1', { project_id: 'p1', title: 'Here', sort_key: 'a0' });
		r.local('page', 'g2', { project_id: 'p1', title: 'Gone', sort_key: 'a1', deleted_at: at });
		expect(r.projects().map((p) => p.name)).toEqual(['One']);
		expect(r.archivedProjects().map((p) => p.name)).toEqual(['Two']);
		expect(r.project('p3')).toBeUndefined();
		// Its own page can still say it is in the trash.
		expect(r.anyProject('p3')?.deletedAt).toBeTruthy();
		expect(r.anyProject('nowhere')).toBeUndefined();
		expect(r.pages('p1').map((p) => p.title)).toEqual(['Here']);
		expect(r.everyPage('p1').map((p) => p.title)).toEqual(['Here', 'Gone']);
		expect(r.pageCount('p1')).toBe(1);
	});

	it('reads a value it does not know as the default, as a newer app may send one', () => {
		const r = replica();
		const clock = '0000000000001-0000-s';
		r.remote('project', 'p1', { private: 'yes', color: 7 }, { private: clock, color: clock });
		expect(r.project('p1')).toMatchObject({ private: false, color: 'blue', name: '' });
		r.remote('page', 'g1', { aliases: 'x', title: null }, { aliases: clock, title: clock });
		expect(r.page('g1')).toMatchObject({ aliases: [], title: '', projectId: null });
		r.remote('page_field', 'f1', { kind: 'sound' }, { kind: clock });
		r.remote('page_field', 'f1', { page_id: 'g1' }, { page_id: clock });
		expect(r.pageFields('g1')[0].kind).toBe('short_text');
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
				'page',
				id,
				{ unfiled_by: 'me', created_by: 'me', title: id },
				{ unfiled_by: clock(9000), created_by: clock(ms), title: clock(5000 - ms) }
			);
		r.local('page', 'filed', { project_id: 'p1', created_by: 'me' });
		expect(r.unfiled().map((p) => p.id)).toEqual(['new', 'middle', 'old']);
		expect(r.page('old')?.createdAt).toBe(new Date(1000).toISOString());
		expect(r.pageCount(null)).toBe(3);
	});

	it('knows when a page was last changed, by what was typed in it too', () => {
		const r = replica();
		const clock = (ms: number) => `${String(ms).padStart(13, '0')}-0000-x`;
		r.remote('page', 'g1', { title: 'One' }, { title: clock(1000) });
		expect(r.pageEdited('g1')).toBe(new Date(1000).toISOString());
		r.remote('page_field', 'f1', { page_id: 'g1' }, { page_id: clock(2000) });
		expect(r.pageEdited('g1')).toBe(new Date(2000).toISOString());
		r.remote('page_update', 'u1', { page_id: 'g1', data: '' }, { page_id: clock(3000) });
		expect(r.pageEdited('g1')).toBe(new Date(3000).toISOString());
	});

	it('keeps its indexes in step as rows move, go and come back', () => {
		const r = replica();
		const page = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
		const body = `See [the hose](/pages?page=${page}).`;
		r.local('page', 'a', { project_id: 'p1', title: 'A', sort_key: 'a0' });
		r.local('page', 'b', { project_id: 'p1', parent_id: 'a', sort_key: 'a1', body });
		r.local('page', page, { unfiled_by: 'me', title: 'The hose', sort_key: 'a0' });
		r.local('page_update', 'u1', { page_id: page, data: '' });
		const ids = (rows: { id: string }[]) => rows.map((x) => x.id);
		expect(ids(r.pages('p1'))).toEqual(['a', 'b']);
		expect(ids(r.pages(null))).toEqual([page]);
		expect(ids(r.pageUpdates(page))).toEqual(['u1']);
		expect(ids(r.linkedFrom(page))).toEqual(['b']);

		// Moved to another project, then to Unfiled, and its link taken out.
		const later = '9999999999998-0000-x';
		r.remote('page', 'b', { project_id: 'p2', body: '' }, { project_id: later, body: later });
		expect(ids(r.pages('p1'))).toEqual(['a']);
		expect(ids(r.pages('p2'))).toEqual(['b']);
		expect(r.linkedFrom(page)).toEqual([]);
		const last = '9999999999999-0000-x';
		r.remote(
			'page',
			'b',
			{ project_id: null, unfiled_by: 'me' },
			{ project_id: last, unfiled_by: last }
		);
		expect(r.pages('p2')).toEqual([]);
		expect(ids(r.pages(null)).sort()).toEqual([page, 'b'].sort());

		// Deleted, then restored.
		r.local('page', 'a', { deleted_at: '2026-11-03T00:00:00Z' });
		expect(r.pages('p1')).toEqual([]);
		r.local('page', 'a', { deleted_at: null });
		expect(ids(r.pages('p1'))).toEqual(['a']);

		// A bootstrap replaces everything, indexes too.
		const values = { title: 'Z', project_id: 'p1', sort_key: 'a0' };
		r.replaceAll([{ entity: 'page', id: 'z', values, clocks: {} }]);
		expect(ids(r.pages('p1'))).toEqual(['z']);
		expect(r.pages(null)).toEqual([]);
		expect(r.pageUpdates(page)).toEqual([]);
	});

	it('takes a page out with everything on it, and nothing else', () => {
		const r = replica();
		r.local('project', 'p1', { name: 'House' });
		r.local('page', 'a', { project_id: 'p1', title: 'Paint' });
		r.local('page', 'b', { project_id: 'p1', parent_id: 'a', title: 'Under it' });
		const on = { page_id: 'a', deleted_at: null };
		r.local('page_update', 'u', { ...on, data: 'AAA=' });
		r.local('page_thread', 't', on);
		r.local('page_comment', 'c', { ...on, thread_id: 't', deleted_at: '2026-11-03T00:00:00Z' });
		r.local('page_attachment', 'pic', on);
		r.local('page_field', 'f', on);
		r.local('page_drawing', 'd', on);
		r.local('drawing_shape', 's', { ...on, drawing_id: 'd' });
		r.local('page_file', 'l', { ...on, file_id: 'file' });
		r.local('page_update', 'other', { page_id: 'b', data: '' });
		expect(r.takeAway('a').map((x) => x.id)).toEqual(
			expect.arrayContaining(['a', 'u', 't', 'c', 'pic', 'f', 'd', 's', 'l'])
		);
		expect([...r.rows.keys()].sort()).toEqual(['page/b', 'page_update/other', 'project/p1']);
		expect(r.gone.get('a')?.values.title).toBe('Paint');
		// It shows at the top, its page above being gone.
		expect(r.pages('p1').map((p) => p.id)).toEqual(['b']);

		// And back in sight, it is no longer gone.
		const clock = '9999999999999-0000-x';
		r.remote('page', 'a', { project_id: 'p1' }, { project_id: clock });
		expect(r.gone.size).toBe(0);
	});
});
