import { describe, expect, it } from 'vitest';
import { createProject, createSection, deleteSection, setProjectDeleted } from './data';
import { engine } from './engine.svelte';
import { restoreProject } from './restoreProject';

const wait = () => new Promise((r) => setTimeout(r, 5));

describe('restoring a project', () => {
	it('brings back what went to the trash at the same moment, and nothing else', async () => {
		const ws = `restore-${Math.random()}`;
		const replica = engine.sample(ws, []);
		const other = await createProject(ws, { name: 'High Water', type: 'novel' });
		const book = await createProject(ws, { name: 'Low Water', type: 'novel' });
		const chapter = replica.sections(book).find((s) => s.kind === 'chapter')!.id;
		const before = await createSection(ws, book, { kind: 'scene', parentId: chapter });
		await deleteSection(ws, before);
		await wait();
		const live = replica.sections(book).map((s) => s.id);
		expect(live).toHaveLength(2);
		const page = { title: 'Mara', sort_key: 'a0', deleted_at: null };
		await engine.mutate(ws, 'space', 'notes', { project_id: book, kind: 'notes' });
		await engine.mutate(ws, 'page', 'mara', { ...page, space_id: 'notes' });

		// As undoing its making does: every row at one time.
		const at = new Date().toISOString();
		await engine.together(ws, () => {
			for (const id of live) void engine.mutate(ws, 'section', id, { deleted_at: at });
			void engine.mutate(ws, 'page', 'mara', { deleted_at: at });
			void engine.mutate(ws, 'project', book, { deleted_at: at });
			// Another book's, at the same moment by chance.
			for (const s of replica.sections(other))
				void engine.mutate(ws, 'section', s.id, { deleted_at: at });
		});
		expect(replica.sections(book)).toEqual([]);
		await restoreProject(ws, book);
		expect(replica.project(book)?.deletedAt).toBeNull();
		expect(replica.sections(book).map((s) => s.id)).toEqual(live);
		expect(replica.page('mara')?.deletedAt).toBeNull();
		expect(replica.section(before)?.deletedAt).toBeTruthy();
		expect(replica.sections(other)).toEqual([]);
		engine.dropSample(ws);
	});

	it('leaves what was deleted before the project in the trash', async () => {
		const ws = `restore-${Math.random()}`;
		const replica = engine.sample(ws, []);
		const book = await createProject(ws, { name: 'Low Water', type: 'novel' });
		await deleteSection(ws, replica.sections(book).find((s) => s.kind === 'chapter')!.id);
		await wait();
		await setProjectDeleted(ws, book, true);
		await restoreProject(ws, book);
		expect(replica.project(book)?.deletedAt).toBeNull();
		expect(replica.sections(book)).toEqual([]);
		engine.dropSample(ws);
	});
});
