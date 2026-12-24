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

it('takes what another device wrote at once, and keeps what is typed and not saved yet', async () => {
	const { draft, saved, type } = field();
	draft.follow('high');
	expect(draft.text).toBe('high');
	draft.typed('high tide');
	draft.follow('so high');
	expect(draft.text).toBe('so high tide');
	await vi.advanceTimersByTimeAsync(600);
	expect(saved).toEqual(['so high tide']);
	draft.follow('low');
	expect(draft.text).toBe('low');
	await type('er');
	expect(saved.at(-1)).toBe('so high tide');
	draft.flush();
	expect(saved.at(-1)).toBe('lower');
});

it('keeps the number that is typed: two of them make no third', () => {
	const saved: string[] = [];
	const draft = new Draft(
		(text) => saved.push(text),
		undefined,
		(_, mine) => mine
	);
	draft.follow('12');
	draft.typed('125');
	draft.follow('13');
	draft.flush();
	expect([draft.text, saved]).toEqual(['125', ['125']]);
});
