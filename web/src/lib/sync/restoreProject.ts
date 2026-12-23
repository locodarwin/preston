// Bringing a project back from the trash, with what went there with it.
import { engine } from './engine.svelte';
import type { Entity } from './entities';
import type { Row } from './replica.svelte';

/** What a row is in, among the kinds that go to the trash with their project. */
const UP: Partial<Record<Entity, string>> = {
	section: 'parent_id',
	page: 'parent_id',
	folder: 'parent_id',
	file: 'folder_id'
};

/**
 * Restores a project. Deleting one marks the project alone, but undoing the
 * making of one, or an import, sends its sections with it, all at one moment:
 * what was deleted at that moment comes back too, and nothing else.
 */
export async function restoreProject(ws: string, projectId: string): Promise<void> {
	const replica = engine.replica(ws);
	const at = replica?.get('project', projectId)?.values.deleted_at;
	if (!replica || typeof at !== 'string') return;
	// The server writes the same time its own way.
	const then = Date.parse(at);
	const inIt = ({ entity, values }: Row) =>
		(entity === 'page' ? replica.get('space', String(values.space_id))?.values : values)
			?.project_id === projectId;
	const back = [...replica.rows.values()].filter(
		(r) =>
			(r.entity === 'space' || r.entity in UP) &&
			typeof r.values.deleted_at === 'string' &&
			Date.parse(r.values.deleted_at) === then &&
			inIt(r)
	);
	const byId = new Map(back.map((r) => [r.id, r]));
	const depth = (row: Row) => {
		let n = 0;
		for (let r: Row | undefined = row; r && n < back.length; n++)
			r = byId.get(String(r.values[UP[r.entity] ?? '']));
		return n;
	};
	// Each after what it is in, so it has somewhere to be.
	const spaces = back.filter((r) => r.entity === 'space');
	const rest = back.filter((r) => r.entity !== 'space').sort((a, b) => depth(a) - depth(b));
	// All of it before this first waits: what is done meanwhile is a step of its own.
	await engine.together(ws, () => {
		void engine.mutate(ws, 'project', projectId, { deleted_at: null });
		for (const r of [...spaces, ...rest])
			void engine.mutate(ws, r.entity, r.id, { deleted_at: null });
	});
	if (!back.length) return;
	try {
		// And the pictures that are still only on this device.
		const { restorePictures } = await import('./book/pictures');
		await restorePictures(ws, projectId, at);
	} catch (err) {
		// The text is back without them.
		console.warn('Preston: pictures were not restored:', err);
	}
}
