// Voice notes whose page closed while they were recorded. The window that records one holds
// a lock with its name, which the browser frees when that window goes, however it goes.
// Any other window, or the next one that opens, then makes a file of what was recorded.
import { local } from '../sync/db';
import { finish, lockOf } from './store';

const asked = new Set<string>();

/** Takes over each of a person's recordings here once nobody records it any more. */
export async function takeOver(user: string): Promise<void> {
	const mine = (await local.recordings.toArray()).filter((r) => r.user === user);
	await Promise.all(
		mine.map(async ({ id }) => {
			if (asked.has(id)) return;
			asked.add(id);
			const take = async () => {
				const r = await local.recordings.get(id);
				if (r) await finish(r);
			};
			try {
				// Only a page the browser trusts can record, and it has locks.
				if (navigator.locks) await navigator.locks.request(lockOf(id), take);
				else await take();
			} catch (err) {
				// No room, or the like: all of it stays, and is tried again at the next start.
				console.warn('Preston: a voice note waits as it was recorded:', err);
			} finally {
				asked.delete(id);
			}
		})
	);
}
