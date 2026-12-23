import { describe, expect, it } from 'vitest';
import { Clock } from './hlc';
import { Replica } from './replica.svelte';

function replica() {
	return new Replica('ws', new Clock('me'));
}

describe('Replica', () => {
	it('creates rows with every default field', () => {
		const r = replica();
		const op = r.local('section', 's1', { title: 'Hello', sort_key: 'a0' });
		const row = r.get('section', 's1')!;
		expect(row.values).toMatchObject({ title: 'Hello', synopsis: '', deleted_at: null });
		expect(row.clocks.title).toBe(op.hlc);
		expect(row.clocks.synopsis).toBeUndefined();
	});

	it('takes NULs out of text before it is kept or sent', () => {
		const r = replica();
		const op = r.local('section', 's1', { title: 'Hel\0lo', synopsis: '\0a\0b', sort_key: 'a0' });
		expect(r.get('section', 's1')!.values).toMatchObject({ title: 'Hello', synopsis: 'ab' });
		expect(op.fields).toMatchObject({ title: 'Hello', synopsis: 'ab' });
	});

	it('keeps a newer local field when an older one arrives', () => {
		const r = replica();
		r.local('section', 's1', { title: 'Mine', sort_key: 'a0' });
		const changed = r.remote(
			'section',
			's1',
			{ title: 'Theirs' },
			{ title: '0000000000001-0000-x' }
		);
		expect(changed).toBeUndefined();
		expect(r.get('section', 's1')!.values.title).toBe('Mine');
	});

	it('takes a newer remote field and moves its clock past it', () => {
		const r = replica();
		r.local('section', 's1', { title: 'Mine', sort_key: 'a0' });
		const future = '9999999999999-0000-x';
		r.remote('section', 's1', { title: 'Theirs' }, { title: future });
		expect(r.get('section', 's1')!.values.title).toBe('Theirs');
		const next = r.local('section', 's1', { title: 'Again' });
		expect(next.hlc > future).toBe(true);
	});

	it('reverts a rejected edit to the server copy', () => {
		const r = replica();
		r.remote(
			'section',
			's1',
			{ title: 'Ok', sort_key: 'a0' },
			{ title: '0000000000001-0000-s', sort_key: '0000000000001-0000-s' }
		);
		const op = r.local('section', 's1', { title: '' });
		r.revert(op, {
			entity: 'section',
			id: 's1',
			fields: { title: 'Ok' },
			clocks: { title: '0000000000001-0000-s' }
		});
		expect(r.get('section', 's1')!.values.title).toBe('Ok');
	});

	it('drops a rejected new row the server never had', () => {
		const r = replica();
		const op = r.local('section', 's1', { title: 'Nope', sort_key: 'a0' });
		expect(r.revert(op, undefined)).toBeNull();
		expect(r.get('section', 's1')).toBeUndefined();
	});

	it('hides deleted and archived rows from its views', () => {
		const r = replica();
		const at = '2026-10-28T00:00:00Z';
		r.local('project', 'p1', { name: 'One', sort_key: 'a0' });
		r.local('project', 'p2', { name: 'Two', sort_key: 'a1', archived_at: at });
		r.local('project', 'p3', { name: 'Three', sort_key: 'a2', deleted_at: at });
		r.local('section', 's1', { project_id: 'p1', title: 'Here', sort_key: 'a0' });
		r.local('section', 's2', { project_id: 'p1', title: 'Gone', sort_key: 'a1', deleted_at: at });
		expect(r.projects().map((p) => p.name)).toEqual(['One']);
		expect(r.archivedProjects().map((p) => p.name)).toEqual(['Two']);
		expect(r.project('p3')).toBeUndefined();
		// Its own page can still say it is in the trash.
		expect(r.anyProject('p3')?.deletedAt).toBeTruthy();
		expect(r.anyProject('nowhere')).toBeUndefined();
		expect(r.sections('p1').map((s) => s.title)).toEqual(['Here']);
		expect(r.everySection('p1').map((s) => s.title)).toEqual(['Here', 'Gone']);
	});

	it('reads a value it does not know as the default, as a newer app may send one', () => {
		const r = replica();
		const clocks = { type: '0000000000001-0000-s', status: '0000000000001-0000-s' };
		r.remote('project', 'p1', { type: 'opera', status: 'resting' }, clocks);
		expect(r.project('p1')).toMatchObject({ type: 'other', status: 'drafting', name: '' });
		r.remote('section', 's1', { kind: 'matter' }, { kind: '0000000000001-0000-s' });
		expect(r.section('s1')).toMatchObject({ kind: 'matter', role: 'other', numbered: true });
	});

	it('orders a series by number, and shows no series a guest was not given', () => {
		const r = replica();
		for (const [id, number] of [
			['none', ''],
			['ten', '10'],
			['two-half', '2.5'],
			['two', '2']
		])
			r.local('project', id, { name: id, series_id: 'se', series_number: number, sort_key: 'a0' });
		expect(r.seriesProjects('se').map((p) => p.id)).toEqual(['two', 'two-half', 'ten', 'none']);
		expect(r.series('se')).toBeUndefined();
		r.local('series', 'se', { name: 'Tides', sort_key: 'a0' });
		expect(r.series('se')?.name).toBe('Tides');
		r.local('series', 'se', { deleted_at: '2026-10-28T00:00:00Z' });
		expect(r.series('se')).toBeUndefined();
		expect(r.allSeries()).toEqual([]);
	});

	it('knows when a project was last changed, by what was typed in it too', () => {
		const r = replica();
		const clock = (ms: number) => `${String(ms).padStart(13, '0')}-0000-x`;
		r.remote('project', 'p1', { name: 'One' }, { name: clock(1000) });
		r.remote('section', 's1', { project_id: 'p1' }, { project_id: clock(2000) });
		expect(r.projectEdited('p1')).toBe(new Date(2000).toISOString());
		r.remote('section_update', 'u1', { section_id: 's1', data: '' }, { section_id: clock(3000) });
		expect(r.projectEdited('p1')).toBe(new Date(3000).toISOString());
	});

	it('keeps its indexes in step as rows move, go and come back', () => {
		const r = replica();
		const page = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
		const body = `See [the ford](/projects/p1?tab=bible&page=${page}).`;
		r.local('section', 'a', { project_id: 'p1', title: 'A', sort_key: 'a0' });
		r.local('section', 'b', { project_id: 'p1', parent_id: 'a', sort_key: 'a1', body });
		r.local('section_update', 'u1', { section_id: 'a', data: '' });
		r.local('page_update', 'u2', { page_id: page, data: '' });
		r.local('page', page, { space_id: 's1', title: 'The ford', sort_key: 'a0' });
		const ids = (rows: { id: string }[]) => rows.map((x) => x.id);
		expect(ids(r.sections('p1'))).toEqual(['a', 'b']);
		expect(ids(r.sectionUpdates('a'))).toEqual(['u1']);
		expect(ids(r.pageUpdates(page))).toEqual(['u2']);
		expect(ids(r.linkedFrom(page).sections)).toEqual(['b']);

		// Moved to another project, and its link taken out.
		const later = '9999999999999-0000-x';
		r.remote('section', 'b', { project_id: 'p2', body: '' }, { project_id: later, body: later });
		expect(ids(r.sections('p1'))).toEqual(['a']);
		expect(ids(r.sections('p2'))).toEqual(['b']);
		expect(r.linkedFrom(page).sections).toEqual([]);

		// Deleted, then restored.
		r.local('section', 'a', { deleted_at: '2026-11-03T00:00:00Z' });
		expect(r.sections('p1')).toEqual([]);
		r.local('section', 'a', { deleted_at: null });
		expect(ids(r.sections('p1'))).toEqual(['a']);

		// A bootstrap replaces everything, indexes too.
		const values = { title: 'Z', project_id: 'p1', sort_key: 'a0' };
		r.replaceAll([{ entity: 'section', id: 'z', values, clocks: {} }]);
		expect(ids(r.sections('p1'))).toEqual(['z']);
		expect(r.sections('p2')).toEqual([]);
		expect(r.sectionUpdates('a')).toEqual([]);
	});

	it('marks a section when any of its rows change, and no other', () => {
		const r = replica();
		const add = (id: string, section: string) =>
			r.local('section_update', id, { section_id: section, data: 'AAA=' });
		for (const s of ['a', 'b', 'c']) add(`${s}1`, s);
		/** The sections a change marks. */
		const marked = (change: () => void) => {
			const before = ['a', 'b', 'c', 'none'].map((s) => [s, r.sectionMark(s)] as const);
			change();
			return before.filter(([s, mark]) => r.sectionMark(s) !== mark).map(([s]) => s);
		};
		const late = (n: number) => `999999999999${n}-0000-x`;
		expect(marked(() => {})).toEqual([]);
		expect(marked(() => add('a2', 'a'))).toEqual(['a']);
		expect(marked(() => add('n1', 'none'))).toEqual(['none']);
		expect(
			marked(() => r.remote('section_update', 'b1', { data: 'AAE=' }, { data: late(1) }))
		).toEqual(['b']);
		// Moved: the one it left and the one it is in now.
		const to = { section_id: 'c' };
		expect(marked(() => r.remote('section_update', 'b1', to, { section_id: late(2) }))).toEqual([
			'b',
			'c'
		]);
		expect(marked(() => r.local('section_update', 'c1', { deleted_at: 'now' }))).toEqual(['c']);
		expect(marked(() => r.local('section_update', 'c1', { deleted_at: null }))).toEqual(['c']);
		expect(marked(() => r.forget('section_update', 'a1'))).toEqual(['a']);
		// Refused by the server: gone, or as it was.
		const op = r.local('section_update', 'a3', { section_id: 'a', data: '' });
		expect(marked(() => r.revert(op, undefined))).toEqual(['a']);
		// Not the text of a section, nor a page's rows.
		expect(
			marked(() => {
				r.local('section', 'a', { title: 'A', project_id: 'p1' });
				r.local('page_update', 'u9', { page_id: 'a', data: '' });
			})
		).toEqual([]);
		// All replaced: every one, those with the same rows and those with none.
		const rows = [...r.rows.values()];
		expect(marked(() => r.replaceAll(rows))).toEqual(['a', 'b', 'c', 'none']);
		expect(marked(() => r.replaceAll([]))).toEqual(['a', 'b', 'c', 'none']);
	});

	it('never gives two libraries the same mark', () => {
		const [one, two] = [replica(), replica()];
		for (const r of [one, two]) r.local('section_update', 'u', { section_id: 'a', data: '' });
		expect(one.sectionMark('a')).not.toBe(two.sectionMark('a'));
		expect(one.sectionMark('b')).not.toBe(two.sectionMark('b'));
	});
});
