import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	createSubnotebook,
	moveSubnotebook,
	renameSubnotebook,
	restore,
	setSubnotebookArchived,
	setSubnotebookDeleted,
	updateSubnotebook
} from './data';
import { engine } from './engine.svelte';
import { createNote } from './notes';

// A sample notebook keeps edits in memory, so the engine runs without a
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
		.subnotebooks()
		.map((p) => p.name);

describe('subnotebooks', () => {
	it('start empty, each in a color of its own, and undo as one', async () => {
		const house = await createSubnotebook(ws, { name: ' House ' });
		expect(lib().subnotebook(house)).toMatchObject({
			name: 'House',
			language: 'en-US',
			private: false,
			archivedAt: null
		});
		const trip = await createSubnotebook(ws, { name: 'Trip', color: 'teal' });
		expect(lib().subnotebook(trip)?.color).toBe('teal');
		const third = await createSubnotebook(ws, { name: 'Third' });
		const colors = [house, trip, third].map((id) => lib().subnotebook(id)!.color);
		expect(new Set(colors).size).toBe(3);
		expect(lib().notes(house)).toEqual([]);
		expect(names()).toEqual(['House', 'Trip', 'Third']);
		await engine.undo();
		expect(names()).toEqual(['House', 'Trip']);
	});

	it('are renamed, described, moved, archived, trashed and restored', async () => {
		const a = await createSubnotebook(ws, { name: 'A' });
		const b = await createSubnotebook(ws, { name: 'B' });
		await renameSubnotebook(ws, a, 'A2');
		await updateSubnotebook(ws, a, { description: ' Things to keep ', language: 'en-GB' });
		expect(lib().subnotebook(a)).toMatchObject({
			name: 'A2',
			description: 'Things to keep',
			language: 'en-GB'
		});
		await moveSubnotebook(ws, b, -1);
		expect(names()).toEqual(['B', 'A2']);
		await moveSubnotebook(ws, b, -1); // first already
		expect(names()).toEqual(['B', 'A2']);
		await setSubnotebookArchived(ws, a, true);
		expect(names()).toEqual(['B']);
		expect(
			lib()
				.archivedSubnotebooks()
				.map((p) => p.id)
		).toEqual([a]);
		await setSubnotebookArchived(ws, a, false);
		await setSubnotebookDeleted(ws, b, true);
		expect(names()).toEqual(['A2']);
		await setSubnotebookDeleted(ws, b, false);
		expect(names()).toEqual(['B', 'A2']);
	});

	it('keep their notes while they are archived or in the trash', async () => {
		const id = await createSubnotebook(ws, { name: 'House' });
		await createNote(ws, { subnotebookId: id, title: 'Paint' });
		await setSubnotebookDeleted(ws, id, true);
		await setSubnotebookDeleted(ws, id, false);
		expect(
			lib()
				.notes(id)
				.map((p) => p.title)
		).toEqual(['Paint']);
	});

	it("come back from the server's copy of the trash", async () => {
		const at = '0000000000001-0000-s';
		await restore(ws, {
			entity: 'subnotebook',
			id: 'gone',
			fields: { name: 'Gone', deleted_at: '2026-11-01T00:00:00Z' },
			clocks: { name: at, deleted_at: at }
		});
		expect(names()).toEqual(['Gone']);
	});
});
