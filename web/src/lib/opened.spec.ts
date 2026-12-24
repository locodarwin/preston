import { beforeEach, describe, expect, it, vi } from 'vitest';

const went: string[] = [];
vi.mock('$app/navigation', () => ({ goto: async (to: string) => void went.push(to) }));
const gone = new Set<string>();
let stored: string | null = null;
vi.stubGlobal('localStorage', {
	getItem: () => stored,
	setItem: (_: string, v: string) => (stored = v)
});
vi.mock('./session.svelte', () => ({ session: { notebook: { id: 'w' } } }));
vi.mock('./sync/engine.svelte', () => ({
	engine: {
		replica: () => ({
			isLive: (id: string) => !gone.has(id),
			note: (id: string) => ({ id, subnotebookId: null })
		})
	}
}));

const { recentNotes, way } = await import('./opened.svelte');

describe('the notes that were open', () => {
	beforeEach(() => {
		gone.clear();
		went.length = 0;
	});

	it('are gone through back and forward, past those that are no longer there', async () => {
		for (const id of ['a', 'b', 'c', 'd']) way.show('w', id);
		gone.add('c');
		expect(way.can(1)).toBe(false);
		await way.go(-1);
		expect(went.at(-1)).toContain('note=b');
		way.show('w', 'b');
		await way.go(1);
		expect(went.at(-1)).toContain('note=d');
		way.show('w', 'd');
		await way.go(-1);
		way.show('w', 'b');
		// Another one from here: what was ahead is no more.
		way.show('w', 'e');
		expect(way.can(1)).toBe(false);
	});

	it('are remembered, the last one first and each once', () => {
		for (const id of ['a', 'b', 'a']) way.show('w', id);
		way.show('elsewhere', 'z');
		expect(recentNotes('w', 2).map((n) => n.id)).toEqual(['a', 'b']);
	});
});
