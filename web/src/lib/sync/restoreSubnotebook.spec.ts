import { describe, expect, it } from 'vitest';
import { createSubnotebook, setSubnotebookDeleted } from './data';
import { engine } from './engine.svelte';
import { createNote, deleteNote } from './notes';
import { restoreSubnotebook } from './restoreSubnotebook';

const wait = () => new Promise((r) => setTimeout(r, 5));

describe('restoring a subnotebook', () => {
	it('brings back what went to the trash at the same moment, and nothing else', async () => {
		const ws = `restore-${Math.random()}`;
		const replica = engine.sample(ws, []);
		const other = await createSubnotebook(ws, { name: 'Trip' });
		const house = await createSubnotebook(ws, { name: 'House' });
		const paint = await createNote(ws, { subnotebookId: house, title: 'Paint' });
		await createNote(ws, { subnotebookId: house, parentId: paint, title: 'Colors' });
		await createNote(ws, { subnotebookId: other, title: 'Packing' });
		const before = await createNote(ws, { subnotebookId: house, title: 'Old' });
		await deleteNote(ws, before);
		await wait();
		const live = replica.notes(house).map((p) => p.id);
		expect(live).toHaveLength(2);
		await engine.mutate(ws, 'folder', 'plans', { subnotebook_id: house, name: 'Plans' });

		// As undoing its making does: every row at one time.
		const at = new Date().toISOString();
		await engine.together(ws, () => {
			for (const id of live) void engine.mutate(ws, 'note', id, { deleted_at: at });
			void engine.mutate(ws, 'folder', 'plans', { deleted_at: at });
			void engine.mutate(ws, 'subnotebook', house, { deleted_at: at });
			// Another subnotebook's, at the same moment by chance.
			for (const p of replica.notes(other))
				void engine.mutate(ws, 'note', p.id, { deleted_at: at });
		});
		expect(replica.notes(house)).toEqual([]);
		await restoreSubnotebook(ws, house);
		expect(replica.subnotebook(house)?.deletedAt).toBeNull();
		expect(
			replica
				.notes(house)
				.map((p) => p.id)
				.sort()
		).toEqual(live.sort());
		expect(replica.folder('plans')?.deletedAt).toBeNull();
		expect(replica.note(before)?.deletedAt).toBeTruthy();
		expect(replica.notes(other)).toEqual([]);
		engine.dropSample(ws);
	});

	it('leaves what was deleted before the subnotebook in the trash', async () => {
		const ws = `restore-${Math.random()}`;
		const replica = engine.sample(ws, []);
		const house = await createSubnotebook(ws, { name: 'House' });
		await deleteNote(ws, await createNote(ws, { subnotebookId: house, title: 'Old' }));
		await wait();
		await setSubnotebookDeleted(ws, house, true);
		await restoreSubnotebook(ws, house);
		expect(replica.subnotebook(house)?.deletedAt).toBeNull();
		expect(replica.notes(house)).toEqual([]);
		engine.dropSample(ws);
	});
});
