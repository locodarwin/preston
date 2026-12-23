// Bringing a subnotebook back from the trash, with what went there with it.
import { engine } from './engine.svelte';
import type { Entity } from './entities';
import type { Row } from './replica.svelte';

/** What a row is in, among the kinds that go to the trash with their subnotebook. */
const UP: Partial<Record<Entity, string>> = {
	note: 'parent_id',
	folder: 'parent_id',
	file: 'folder_id'
};

/**
 * Restores a subnotebook. Deleting one marks the subnotebook alone, but undoing the
 * making of one, or an import, sends its notes with it, all at one moment:
 * what was deleted at that moment comes back too, and nothing else.
 */
export async function restoreSubnotebook(ws: string, subnotebookId: string): Promise<void> {
	const replica = engine.replica(ws);
	const at = replica?.get('subnotebook', subnotebookId)?.values.deleted_at;
	if (!replica || typeof at !== 'string') return;
	// The server writes the same time its own way.
	const then = Date.parse(at);
	const back = [...replica.rows.values()].filter(
		(r) =>
			r.entity in UP &&
			r.values.subnotebook_id === subnotebookId &&
			typeof r.values.deleted_at === 'string' &&
			Date.parse(r.values.deleted_at) === then
	);
	const byId = new Map(back.map((r) => [r.id, r]));
	const depth = (row: Row) => {
		let n = 0;
		for (let r: Row | undefined = row; r && n < back.length; n++)
			r = byId.get(String(r.values[UP[r.entity] ?? '']));
		return n;
	};
	// Each after what it is in, so it has somewhere to be.
	back.sort((a, b) => depth(a) - depth(b));
	// All of it before this first waits: what is done meanwhile is a step of its own.
	await engine.together(ws, () => {
		void engine.mutate(ws, 'subnotebook', subnotebookId, { deleted_at: null });
		for (const r of back) void engine.mutate(ws, r.entity, r.id, { deleted_at: null });
	});
	if (!back.length) return;
	try {
		// And the files an import brought that are still only on this device.
		const { restoreFiles } = await import('./pictures');
		await restoreFiles(ws, subnotebookId, at);
	} catch (err) {
		// The text is back without them.
		console.warn('Preston: files were not restored:', err);
	}
}
