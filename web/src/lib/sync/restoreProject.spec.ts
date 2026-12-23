import { describe, expect, it } from 'vitest';
import { createProject, setProjectDeleted } from './data';
import { engine } from './engine.svelte';
import { createPage, deletePage } from './pages';
import { restoreProject } from './restoreProject';

const wait = () => new Promise((r) => setTimeout(r, 5));

describe('restoring a project', () => {
	it('brings back what went to the trash at the same moment, and nothing else', async () => {
		const ws = `restore-${Math.random()}`;
		const replica = engine.sample(ws, []);
		const other = await createProject(ws, { name: 'Trip' });
		const house = await createProject(ws, { name: 'House' });
		const paint = await createPage(ws, { projectId: house, title: 'Paint' });
		await createPage(ws, { projectId: house, parentId: paint, title: 'Colors' });
		await createPage(ws, { projectId: other, title: 'Packing' });
		const before = await createPage(ws, { projectId: house, title: 'Old' });
		await deletePage(ws, before);
		await wait();
		const live = replica.pages(house).map((p) => p.id);
		expect(live).toHaveLength(2);
		await engine.mutate(ws, 'folder', 'plans', { project_id: house, name: 'Plans' });

		// As undoing its making does: every row at one time.
		const at = new Date().toISOString();
		await engine.together(ws, () => {
			for (const id of live) void engine.mutate(ws, 'page', id, { deleted_at: at });
			void engine.mutate(ws, 'folder', 'plans', { deleted_at: at });
			void engine.mutate(ws, 'project', house, { deleted_at: at });
			// Another project's, at the same moment by chance.
			for (const p of replica.pages(other))
				void engine.mutate(ws, 'page', p.id, { deleted_at: at });
		});
		expect(replica.pages(house)).toEqual([]);
		await restoreProject(ws, house);
		expect(replica.project(house)?.deletedAt).toBeNull();
		expect(
			replica
				.pages(house)
				.map((p) => p.id)
				.sort()
		).toEqual(live.sort());
		expect(replica.folder('plans')?.deletedAt).toBeNull();
		expect(replica.page(before)?.deletedAt).toBeTruthy();
		expect(replica.pages(other)).toEqual([]);
		engine.dropSample(ws);
	});

	it('leaves what was deleted before the project in the trash', async () => {
		const ws = `restore-${Math.random()}`;
		const replica = engine.sample(ws, []);
		const house = await createProject(ws, { name: 'House' });
		await deletePage(ws, await createPage(ws, { projectId: house, title: 'Old' }));
		await wait();
		await setProjectDeleted(ws, house, true);
		await restoreProject(ws, house);
		expect(replica.project(house)?.deletedAt).toBeNull();
		expect(replica.pages(house)).toEqual([]);
		engine.dropSample(ws);
	});
});
