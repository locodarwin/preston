import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	createProject,
	moveProject,
	renameProject,
	restore,
	setProjectArchived,
	setProjectDeleted,
	updateProject
} from './data';
import { engine } from './engine.svelte';
import { createPage } from './pages';

// A sample library keeps edits in memory, so the engine runs without a
// database or a server.
let ws = '';
const lib = () => engine.replica(ws)!;
beforeEach(() => {
	ws = `data-${Math.random()}`;
	engine.sample(ws, []);
});
afterEach(() => engine.dropSample(ws));

const names = () =>
	lib()
		.projects()
		.map((p) => p.name);

describe('projects', () => {
	it('start empty, each in a color of its own, and undo as one', async () => {
		const house = await createProject(ws, { name: ' House ' });
		expect(lib().project(house)).toMatchObject({
			name: 'House',
			language: 'en-US',
			private: false,
			archivedAt: null
		});
		const trip = await createProject(ws, { name: 'Trip', color: 'teal' });
		expect(lib().project(trip)?.color).toBe('teal');
		const third = await createProject(ws, { name: 'Third' });
		const colors = [house, trip, third].map((id) => lib().project(id)!.color);
		expect(new Set(colors).size).toBe(3);
		expect(lib().pages(house)).toEqual([]);
		expect(names()).toEqual(['House', 'Trip', 'Third']);
		await engine.undo();
		expect(names()).toEqual(['House', 'Trip']);
	});

	it('are renamed, described, moved, archived, trashed and restored', async () => {
		const a = await createProject(ws, { name: 'A' });
		const b = await createProject(ws, { name: 'B' });
		await renameProject(ws, a, 'A2');
		await updateProject(ws, a, { description: ' Things to keep ', language: 'en-GB' });
		expect(lib().project(a)).toMatchObject({
			name: 'A2',
			description: 'Things to keep',
			language: 'en-GB'
		});
		await moveProject(ws, b, -1);
		expect(names()).toEqual(['B', 'A2']);
		await moveProject(ws, b, -1); // first already
		expect(names()).toEqual(['B', 'A2']);
		await setProjectArchived(ws, a, true);
		expect(names()).toEqual(['B']);
		expect(
			lib()
				.archivedProjects()
				.map((p) => p.id)
		).toEqual([a]);
		await setProjectArchived(ws, a, false);
		await setProjectDeleted(ws, b, true);
		expect(names()).toEqual(['A2']);
		await setProjectDeleted(ws, b, false);
		expect(names()).toEqual(['B', 'A2']);
	});

	it('keep their pages while they are archived or in the trash', async () => {
		const id = await createProject(ws, { name: 'House' });
		await createPage(ws, { projectId: id, title: 'Paint' });
		await setProjectDeleted(ws, id, true);
		await setProjectDeleted(ws, id, false);
		expect(
			lib()
				.pages(id)
				.map((p) => p.title)
		).toEqual(['Paint']);
	});

	it("come back from the server's copy of the trash", async () => {
		const at = '0000000000001-0000-s';
		await restore(ws, {
			entity: 'project',
			id: 'gone',
			fields: { name: 'Gone', deleted_at: '2026-11-01T00:00:00Z' },
			clocks: { name: at, deleted_at: at }
		});
		expect(names()).toEqual(['Gone']);
	});
});
