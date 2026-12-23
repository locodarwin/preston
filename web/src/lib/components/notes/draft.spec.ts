import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Draft } from './draft.svelte';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** A field whose row holds what is saved without the spaces around it, as most do. */
function field() {
	const saved: string[] = [];
	const draft = new Draft((text) => {
		saved.push(text.trim());
		draft.follow(text.trim());
	});
	const type = async (words: string, every = 100) => {
		for (const letter of words) {
			draft.typed(draft.text + letter);
			await vi.advanceTimersByTimeAsync(every);
		}
	};
	return { draft, saved, type };
}

it('is saved while someone types without a pause, and nothing typed changes under them', async () => {
	const { draft, saved, type } = field();
	const words = 'the tide was out and the boats lay over in the mud';
	await type(words);
	expect(draft.text).toBe(words);
	// Twice a second, give or take the first and the last.
	expect(saved.length).toBeGreaterThan(words.length / 6);
	draft.flush();
	expect(saved.at(-1)).toBe(words);
});

it('keeps the space at the end of what is saved, for the word that comes next', async () => {
	const { draft, type } = field();
	await type('low ', 200);
	await vi.advanceTimersByTimeAsync(600);
	expect(draft.text).toBe('low ');
	await type('tide');
	expect(draft.text).toBe('low tide');
});

it('takes what another device wrote once nothing typed waits', async () => {
	const { draft, type } = field();
	await type('low');
	draft.follow('high');
	expect(draft.text).toBe('low');
	draft.flush();
	draft.follow('high');
	expect(draft.text).toBe('high');
});
