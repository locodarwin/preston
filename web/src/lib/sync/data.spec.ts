import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { flat, placeForNew, placeToMove, treeOf } from '../book/tree';
import {
	createProject,
	createSection,
	createSeries,
	deleteSection,
	moveProject,
	moveSection,
	moveSeries,
	nextSeriesNumber,
	renameProject,
	restore,
	restoreSection,
	setProjectArchived,
	setProjectDeleted,
	setSeriesDeleted,
	updateSection,
	updateSeries
} from './data';
import { engine } from './engine.svelte';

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
/** A project's sections as they read, each set in by its depth. */
const outline = (projectId: string) =>
	flat(treeOf(lib().sections(projectId))).map(
		(n) => '-'.repeat(n.depth - 1) + (n.section.title || n.section.kind)
	);

describe('projects', () => {
	it('start with somewhere to write, by their type, and undo as one', async () => {
		const novel = await createProject(ws, { name: ' The Ford ', type: 'novel' });
		expect(lib().project(novel)).toMatchObject({
			name: 'The Ford',
			type: 'novel',
			status: 'drafting'
		});
		expect(outline(novel)).toEqual(['chapter', '-scene']);
		const poems = await createProject(ws, { name: 'Poems', type: 'poetry' });
		expect(outline(poems)).toEqual(['scene']);
		expect(names()).toEqual(['The Ford', 'Poems']);
		await engine.undo();
		expect(names()).toEqual(['The Ford']);
		expect(outline(poems)).toEqual([]);
	});

	it('take the next number in their series', async () => {
		const series = await createSeries(ws, 'Tides');
		const make = (name: string) =>
			createProject(ws, { name, type: 'novel', seriesId: series }, { empty: true });
		const one = await make('One');
		const two = await make('Two');
		expect([one, two].map((id) => lib().project(id)?.seriesNumber)).toEqual(['1', '2']);
		expect(nextSeriesNumber(['1', '2.5', 'x'])).toBe('3');
	});

	it('are renamed, moved, archived, trashed and restored', async () => {
		const a = await createProject(ws, { name: 'A', type: 'novel' }, { empty: true });
		const b = await createProject(ws, { name: 'B', type: 'novel' }, { empty: true });
		await renameProject(ws, a, 'A2');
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

describe('series', () => {
	it('keep their projects when trashed, and have them again when restored', async () => {
		const a = await createSeries(ws, 'A');
		const b = await createSeries(ws, 'B', ' Second ');
		await moveSeries(ws, b, -1);
		await updateSeries(ws, a, { name: 'A2' });
		expect(
			lib()
				.allSeries()
				.map((s) => s.name)
		).toEqual(['B', 'A2']);
		expect(lib().series(b)?.description).toBe('Second');
		const p = await createProject(ws, { name: 'P', type: 'novel', seriesId: a }, { empty: true });
		await setSeriesDeleted(ws, a, true);
		expect(lib().series(a)).toBeUndefined();
		expect(names()).toEqual(['P']);
		await setSeriesDeleted(ws, a, false);
		expect(
			lib()
				.seriesProjects(a)
				.map((x) => x.id)
		).toEqual([p]);
	});
});

describe('sections', () => {
	/** A part of two chapters, the first with two scenes. */
	async function book() {
		const project = await createProject(ws, { name: 'Book', type: 'novel' }, { empty: true });
		const make = (kind: 'part' | 'chapter' | 'scene', title: string, parentId: string | null) =>
			createSection(ws, project, { kind, title, parentId });
		const part = await make('part', 'Part', null);
		const one = await make('chapter', 'One', part);
		const a = await make('scene', 'a', one);
		const b = await make('scene', 'b', one);
		const two = await make('chapter', 'Two', part);
		return { project, part, one, two, a, b };
	}

	it('are made last in their parent, or at the place given', async () => {
		const { project, a } = await book();
		expect(outline(project)).toEqual(['Part', '-One', '--a', '--b', '-Two']);
		const place = placeForNew(treeOf(lib().sections(project)), 'scene', a);
		await createSection(ws, project, { kind: 'scene', title: 'a2' }, place);
		expect(outline(project)).toEqual(['Part', '-One', '--a', '--a2', '--b', '-Two']);
	});

	it('are changed and moved, on into the next chapter', async () => {
		const { project, b, two } = await book();
		await updateSection(ws, b, { title: 'b2', included: false });
		await moveSection(ws, b, placeToMove(treeOf(lib().sections(project)), b, 'down')!);
		expect(outline(project)).toEqual(['Part', '-One', '--a', '-Two', '--b2']);
		expect(lib().section(b)).toMatchObject({ parentId: two, included: false });
	});

	it('go to the trash with what is in them, and undo as one', async () => {
		const { project, one } = await book();
		await deleteSection(ws, one);
		expect(outline(project)).toEqual(['Part', '-Two']);
		await engine.undo();
		expect(outline(project)).toEqual(['Part', '-One', '--a', '--b', '-Two']);
	});

	it('come back with what went with them and what they were in, and nothing trashed before', async () => {
		const { project, part, one, a } = await book();
		await deleteSection(ws, a);
		await new Promise((r) => setTimeout(r, 2)); // another moment, so another trashing
		await deleteSection(ws, part);
		expect(outline(project)).toEqual([]);
		await restoreSection(ws, one);
		expect(outline(project)).toEqual(['Part', '-One', '--b']);
		await restoreSection(ws, a);
		expect(outline(project)).toEqual(['Part', '-One', '--a', '--b']);
	});

	it('come back with the pictures that went with them, and one undo sends both back', async () => {
		const { project, one, a } = await book();
		const file = (id: string, deleted_at: string) => {
			const fields = { project_id: project, name: id, deleted_at };
			const clocks = Object.fromEntries(Object.keys(fields).map((k) => [k, '0-0000-server']));
			lib().remote('file', id, fields, clocks);
		};
		await deleteSection(ws, a);
		await new Promise((r) => setTimeout(r, 2));
		await deleteSection(ws, one);
		const at = (id: string) => lib().section(id)!.deletedAt!;
		// The server writes a time its own way.
		file('of-a', at(a).replace('Z', '000Z'));
		file('of-one', at(one));
		file('by-itself', '2026-01-01T00:00:00.000Z');
		const trashed = () =>
			['of-a', 'of-one', 'by-itself'].filter((id) => lib().file(id)!.deletedAt !== null);
		// The scene brings its chapter, trashed later, and so the chapter's pictures.
		await restoreSection(ws, a);
		expect(trashed()).toEqual(['by-itself']);
		await engine.undo();
		expect(trashed()).toEqual(['of-a', 'of-one', 'by-itself']);
		expect(outline(project)).toEqual(['Part', '-Two']);
	});
});
