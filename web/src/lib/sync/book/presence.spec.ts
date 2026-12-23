// Who else is in a book: what is said to the server, and what is made of what
// it passes on. The server here is a function that does as the real one does.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { fromBase64, toBase64 } from '../docs';

const said: string[] = [];
let heard: (update: string) => void = () => {};
let rejoin = () => {};
const leave = vi.fn();
vi.mock('../engine.svelte', () => ({
	engine: {
		presence: (_ws: string, doc: string, h: typeof heard, r: typeof rejoin) => {
			expect(doc).toBe('project:p1');
			[heard, rejoin] = [h, r];
			return { say: (u: string) => said.push(u), leave };
		}
	}
}));
const { BookPresence, colorOf } = await import('./presence');

/** The state in the last thing said, as another window reads it. */
function last(): unknown {
	const doc = new Y.Doc();
	const a = new Awareness(doc);
	a.setLocalState(null);
	applyAwarenessUpdate(a, fromBase64(said.at(-1)!), 'x');
	const all = [...a.getStates().values()];
	a.destroy();
	return all[0] ?? null;
}
/** Says something as another window, as the server hands it on. */
function from(client: number, state: Record<string, unknown> | null) {
	const doc = new Y.Doc();
	doc.clientID = client;
	const a = new Awareness(doc);
	a.setLocalState(state);
	heard(toBase64(encodeAwarenessUpdate(a, [client])));
	a.destroy();
}

let changed: ReturnType<typeof vi.fn<() => void>>;
let here: InstanceType<typeof BookPresence>;
beforeEach(() => {
	vi.useFakeTimers();
	said.length = 0;
	leave.mockClear();
	changed = vi.fn<() => void>();
	here = new BookPresence('w1', 'p1', (id) => (id === 'u2' ? 'Bo' : undefined), changed);
});
afterEach(() => {
	here.close();
	vi.useRealTimers();
});

describe('presence in a book', () => {
	const cursor = { sectionId: 's1', anchor: { a: 1 }, head: { a: 2 } };

	it('says where the cursor is under the one key the server passes on, not at every move', () => {
		expect(last()).toEqual({ book: null });
		said.length = 0;
		for (let i = 0; i < 20; i++) here.setCursor({ ...cursor, head: { a: i } });
		vi.advanceTimersByTime(150);
		expect(said).toHaveLength(1);
		expect(last()).toEqual({ book: { ...cursor, head: { a: 19 } } });
		here.setCursor({ ...cursor, head: { a: 19 } });
		vi.advanceTimersByTime(150);
		expect(said).toHaveLength(1);
	});

	it('says it again when asked and after a reconnect, and nothing again when there is no cursor', () => {
		said.length = 0;
		here.again();
		expect(said).toHaveLength(0);
		here.setCursor(cursor);
		vi.advanceTimersByTime(150);
		here.again();
		rejoin();
		expect(said).toHaveLength(3);
		expect(last()).toEqual({ book: cursor });
	});

	it('knows others by what the server says of them, and trusts no cursor that is not one', () => {
		from(7, { book: cursor, user: { id: 'u2', name: 'Someone else' } });
		from(8, { book: { sectionId: 3 }, user: { id: 'u3' } });
		from(9, { book: { ...cursor, anchor: 'x'.repeat(5000) }, user: { id: 'u2' } });
		from(10, { book: cursor });
		expect(changed).toHaveBeenCalledTimes(4);
		expect(here.peers()).toEqual([
			{ id: '7', userId: 'u2', name: 'Bo', color: colorOf('u2'), cursor },
			{ id: '8', userId: 'u3', name: 'Someone', color: colorOf('u3'), cursor: null },
			{ id: '9', userId: 'u2', name: 'Bo', color: colorOf('u2'), cursor: null }
		]);
		from(7, null);
		expect(here.peers().map((p) => p.id)).toEqual(['8', '9']);
	});

	it('takes itself away when the book closes', () => {
		here.setCursor(cursor);
		here.close();
		expect(last()).toBeNull();
		expect(leave).toHaveBeenCalledOnce();
	});
});
