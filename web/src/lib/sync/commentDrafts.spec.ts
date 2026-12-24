// Comments being written, on a device with room for them and without.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { draftAt, draftsOf, dropDrafts, keepDraft } from './commentDrafts';
import { toasts } from '../toasts.svelte';
import { testStorage } from './testStorage';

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
	vi.stubGlobal(
		'localStorage',
		testStorage(disk, () => (isFull ? 0 : Infinity))
	);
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
	expect([...disk.values()].join()).toContain('Half a thought');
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

it('of two windows are both kept, though each reads before the other has written', () => {
	// What another window writes is seen a moment later: here, only once this one has written.
	const set = localStorage.setItem.bind(localStorage);
	let other: (() => void) | undefined = () => keepDraft(there, 'From the other.');
	vi.spyOn(localStorage, 'setItem').mockImplementation((k, v) => {
		const now = other;
		other = undefined;
		now?.();
		set(k, v);
	});
	keepDraft(here, 'From this one.');
	expect(draftAt(here)).toBe('From this one.');
	expect(draftAt(there)).toBe('From the other.');
	keepDraft(here, '');
	expect(draftsOf('ada').map((d) => d.text)).toEqual(['From the other.']);
});

it('of a version before are still there, and go or change one by one', () => {
	const old = [here, there].map((d, i) => ({ ...d, text: `Old ${i}`, at: i }));
	disk.set('preston.drafts', JSON.stringify(old));
	expect(draftsOf('ada').map((d) => d.text)).toEqual(['Old 0', 'Old 1']);
	keepDraft(here, 'Old 0 and more');
	expect(draftAt(here)).toBe('Old 0 and more');
	expect(draftAt(there)).toBe('Old 1');
	dropDrafts((d) => d.note === there.note);
	expect(draftsOf('ada').map((d) => d.text)).toEqual(['Old 0 and more']);
	expect(disk.has('preston.drafts')).toBe(false);
});
