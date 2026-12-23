// Comments being written, on a device with room for them and without.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { draftAt, draftsOf, dropDrafts, keepDraft } from './commentDrafts';
import { toasts } from '../toasts.svelte';

const here = { user: 'ada', ws: 'w1', note: 'n1', on: 'note' };
const there = { ...here, note: 'n2' };
const disk = new Map<string, string>();
let isFull = false;
let asks = false;
beforeEach(() => {
	vi.useFakeTimers();
	disk.clear();
	isFull = asks = false;
	vi.stubGlobal('window', {
		addEventListener: () => void (asks = true),
		removeEventListener: () => void (asks = false)
	});
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => disk.get(k) ?? null,
		setItem: (k: string, v: string) => {
			if (isFull) throw new DOMException('No room.', 'QuotaExceededError');
			disk.set(k, v);
		},
		removeItem: (k: string) => void disk.delete(k)
	});
});
afterEach(() => {
	dropDrafts(() => true);
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

it('are the page’s own while there is no room, which the person is told, and kept once there is', () => {
	keepDraft(there, 'Kept before.');
	isFull = true;
	keepDraft(here, 'Half a');
	keepDraft(here, 'Half a thought');
	expect(draftAt(here)).toBe('Half a thought');
	expect(draftsOf('ada').map((d) => d.text)).toEqual(['Kept before.', 'Half a thought']);
	expect(toasts.items.map((t) => t.message)).toEqual([expect.stringContaining('not being kept')]);
	expect(asks).toBe(true);
	isFull = false;
	vi.advanceTimersByTime(5000);
	expect(disk.get('preston.drafts')).toContain('Half a thought');
	expect(toasts.items).toEqual([]);
	expect(asks).toBe(false);
});

it('ask for nothing once they are posted', () => {
	isFull = true;
	keepDraft(here, 'Posted soon');
	keepDraft(here, '');
	expect(draftAt(here)).toBe('');
	expect(toasts.items).toEqual([]);
	expect(asks).toBe(false);
});
