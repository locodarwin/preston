// What became of a row that this device has and the server did not send, once
// the server was restored from a backup. It was lost with the restore, or it is
// there and no longer this person's to see, or it was deleted before the backup
// was made. Only the first may be put in Recovered text whole: of the others,
// what other people wrote is not this person's to keep.
import { api, ApiError, call } from '../api/client';
import type { Replica, Row } from '../sync/replica.svelte';

/** The most rows asked about at once (MaxHeld on the server). */
const ASKED = 2000;
const DAY = 24 * 60 * 60 * 1000;

export type Fate = 'lost' | 'closed' | 'deleted';

/** What the server says of the rows a device has. */
export interface Held {
	notebook: 'open' | 'closed' | 'unknown';
	/** Whether this person sees what belongs to the notebook itself. */
	members: boolean;
	/** Whether the backup had all that the device's copy did: what is not there was deleted. */
	behind: boolean;
	/** Rows that are there, and not theirs to see. */
	closed: Set<string>;
	/** What was written from here on may be lost, in milliseconds; 0 when it is not known. */
	since: number;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
export const timeOf = (hlc: string | undefined) => Number(hlc?.slice(0, 13)) || 0;
export const newest = (clocks: Record<string, string>) => Object.values(clocks).sort().at(-1) ?? '';

/**
 * Asks the server about rows that this device has and it did not send. The
 * clocks of a row show that this device was sent it once. Null when the server
 * is too old to say. It throws when there is no answer.
 */
export async function askHeld(
	ws: string,
	epoch: string,
	seq: number,
	rows: Row[]
): Promise<Held | null> {
	const held: Held = {
		notebook: 'unknown',
		members: false,
		behind: false,
		closed: new Set(),
		since: 0
	};
	for (let i = 0; i === 0 || i < rows.length; i += ASKED) {
		const asked = rows.slice(i, i + ASKED).map((r) => ({
			entity: r.entity,
			id: r.id,
			clocks: [...new Set(Object.values(r.clocks))]
		}));
		try {
			const says = await call(
				api.POST('/notebooks/{notebookId}/sync/held', {
					params: { path: { notebookId: ws } },
					body: { epoch, seq, rows: asked }
				})
			);
			held.notebook = says.notebook;
			held.members = says.members;
			held.behind = says.behind;
			for (const id of says.closed) held.closed.add(id);
			// A device's clock may be a day off.
			held.since = says.since ? Math.max(0, Date.parse(says.since) - DAY) : 0;
			if (says.notebook === 'closed') return held;
		} catch (err) {
			if (err instanceof ApiError && (err.status === 404 || err.status === 405)) return null;
			throw err;
		}
	}
	return held;
}

/**
 * What became of a row that the server did not send. In doubt it is closed. `held`
 * is null when the server could not say.
 */
export function fateOf(row: Row, replica: Replica, held: Held | null, user: string): Fate {
	if (!held || !isOpen(row, replica, held, user)) return 'closed';
	return held.behind ? 'deleted' : 'lost';
}

/** Whether this person would see it if it were still there. */
function isOpen(row: Row, replica: Replica, held: Held, user: string): boolean {
	if (held.notebook === 'closed' || held.closed.has(row.id)) return false;
	const v = row.values;
	// What is on a note is where the note is.
	if ('note_id' in v && row.entity !== 'favorite') {
		const note = replica.get('note', str(v.note_id));
		return !!note && isOpen(note, replica, held, user);
	}
	if (row.entity === 'subnotebook') return true;
	const alone = str(row.entity === 'note' ? v.unfiled_by : v.user_id);
	if (alone) return alone === user;
	const place = str(v.subnotebook_id);
	if (!place) return row.entity !== 'note' && (held.notebook === 'unknown' || held.members);
	const subnotebook = replica.get('subnotebook', place);
	return !!subnotebook && isOpen(subnotebook, replica, held, user);
}
