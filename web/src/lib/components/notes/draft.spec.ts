import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { engine } from '../../sync/engine.svelte';
import { saveTyping } from '../../sync/openTexts';
import { settled } from '../../sync/settled';
import { Draft } from './draft.svelte';

/** The server has answered all that was saved here, and what came of it is here. */
let answered = () => {};
beforeEach(() => {
	vi.useFakeTimers();
	settled.sent = undefined;
	vi.spyOn(settled, 'wait').mockImplementation(() => new Promise((ok) => (answered = ok)));
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

/** A field whose row holds what is saved without the spaces around it, as most do. */
function field() {
	const saved: string[] = [];
	/** What each was a change to. */
	const from: string[] = [];
	const draft = new Draft((text, was) => {
		saved.push(text.trim());
		from.push(was.trim());
		draft.follow(text.trim());
	});
	const type = async (words: string, every = 100) => {
		for (const letter of words) {
			draft.typed(draft.text + letter);
			await vi.advanceTimersByTimeAsync(every);
		}
	};
	return { draft, saved, from, type };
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
	const { draft, saved } = field();
	draft.follow('high');
	expect(draft.text).toBe('high');
	draft.typed('high tide');
	draft.follow('so high');
	expect(draft.text).toBe('so high tide');
	await vi.advanceTimersByTimeAsync(600);
	expect(saved).toEqual(['so high tide']);
	// Whoever wrote this had seen that, or has had the time to.
	draft.follow('so high tide at noon');
	expect(draft.text).toBe('so high tide at noon');
	await vi.advanceTimersByTimeAsync(20_000);
	draft.follow('low');
	expect(draft.text).toBe('low');
	draft.left();
	expect(saved).toHaveLength(1);
});

it('keeps every word typed in the last seconds when what comes was written without them', async () => {
	const { draft, saved, type } = field();
	draft.follow('Harbor');
	// Saved a few times on the way, and not sent before the other's.
	await type(' plans for the old boats');
	expect(saved.length).toBeGreaterThan(3);
	draft.follow('Old Harbor');
	expect(draft.text).toBe('Old Harbor plans for the old boats');
	await type(' too');
	draft.left();
	expect(saved.at(-1)).toBe('Old Harbor plans for the old boats too');
	expect(draft.text).toBe('Old Harbor plans for the old boats too');
});

it('puts together what was saved a moment ago and what comes, though nothing more is typed', async () => {
	const { draft, saved, type } = field();
	await type('The Black');
	await vi.advanceTimersByTimeAsync(2000);
	const count = saved.length;
	draft.follow('Castle');
	expect(draft.text).toBe('Castle The Black');
	// It is on its way to the server, which does the same: it is not saved again, not when
	// that comes back either, or when it is left.
	await vi.advanceTimersByTimeAsync(600);
	draft.left();
	expect(draft.text).toBe('Castle The Black');
	draft.follow('Castle The Black');
	await vi.advanceTimersByTimeAsync(20_000);
	expect(saved).toHaveLength(count);
});

it('says what each save is a change to, with what is on its way to the server', async () => {
	const { draft, saved, from, type } = field();
	draft.follow('Harbor');
	await type(' plans');
	await vi.advanceTimersByTimeAsync(600);
	expect([from[0], saved.at(-1)]).toEqual(['Harbor', 'Harbor plans']);
	expect(from.slice(1)).toEqual(saved.slice(0, -1));
	draft.follow('Old Harbor');
	draft.typed(draft.text + ' too');
	draft.left();
	expect([from.at(-1), saved.at(-1)]).toEqual(['Old Harbor plans', 'Old Harbor plans too']);
});

it('saves again what the server turns out not to have, once it has answered', async () => {
	const { draft, saved, from, type } = field();
	draft.follow('Harbor');
	await type(' plans');
	await vi.advanceTimersByTimeAsync(600);
	const count = saved.length;
	draft.follow('Old Harbor');
	// However long that takes: with no connection it is not said twice.
	await vi.advanceTimersByTimeAsync(60_000);
	expect(saved).toHaveLength(count);
	answered();
	await vi.advanceTimersByTimeAsync(600);
	expect(saved.slice(count)).toEqual(['Old Harbor plans']);
	expect(from.at(-1)).toBe('Old Harbor');
});

it('keeps what is in a title for whoever is still at it, after the server chose the other', async () => {
	const saved: [string, string][] = [];
	const draft = new Draft(
		(text, from) => {
			saved.push([text, from]);
			draft.follow(text);
		},
		{ title: true }
	);
	draft.follow('Red boat');
	draft.typed('Green boat');
	await vi.advanceTimersByTimeAsync(600);
	draft.follow('Blue boat');
	answered();
	await vi.advanceTimersByTimeAsync(20_000);
	draft.follow('Blue boat');
	expect([draft.text, saved.length]).toEqual(['Blue Green boat', 1]);
	draft.typed('Blue Green boat house');
	await vi.advanceTimersByTimeAsync(600);
	expect(saved.slice(1)).toEqual([['Blue Green boat house', 'Blue boat']]);
});

it('takes the server’s word for a title that two gave', async () => {
	const saved: string[] = [];
	const draft = new Draft(
		(text) => {
			saved.push(text);
			draft.follow(text);
		},
		{ title: true }
	);
	draft.follow('Red boat');
	draft.typed('Green boat');
	await vi.advanceTimersByTimeAsync(600);
	draft.follow('Blue boat');
	answered();
	await vi.advanceTimersByTimeAsync(600);
	draft.left();
	expect([draft.text, saved]).toEqual(['Blue boat', ['Green boat']]);
});

it('keeps a word that was typed again when both wrote another title', async () => {
	const { draft, saved, type } = field();
	draft.follow('The harbor');
	draft.typed('T');
	await type('he Black');
	draft.follow('Castle');
	expect(draft.text).toBe('Castle The Black');
	draft.left();
	expect(saved.at(-1)).toBe('Castle The Black');
});

it('takes what the server refused, or an undo, for what it is', async () => {
	const { draft, saved, type } = field();
	draft.follow('Castle');
	await type(' Hall');
	await vi.advanceTimersByTimeAsync(600);
	const count = saved.length;
	draft.follow('Castle');
	expect(draft.text).toBe('Castle');
	await vi.advanceTimersByTimeAsync(5000);
	draft.left();
	expect(saved).toHaveLength(count);
});

it('changes nothing under a phone’s keyboard while it is at a word, and nothing goes', async () => {
	const { draft, saved } = field();
	const input = Object.assign(new EventTarget(), {
		...{ value: '', selectionStart: 0, selectionEnd: 0, selectionDirection: 'none' },
		...{ scrollTop: 0, scrollLeft: 0, ownerDocument: { activeElement: null } }
	});
	const gone = draft.field(input as unknown as HTMLInputElement);
	draft.follow('Harbor');
	expect(input.value).toBe('Harbor');
	input.dispatchEvent(new Event('compositionstart'));
	draft.typed('Harbor pla');
	draft.follow('Old Harbor');
	await vi.advanceTimersByTimeAsync(3000);
	expect([draft.text, saved]).toEqual(['Harbor pla', []]);
	draft.typed('Harbor plans');
	input.dispatchEvent(new Event('compositionend'));
	expect([draft.text, input.value]).toEqual(['Old Harbor plans', 'Old Harbor plans']);
	await vi.advanceTimersByTimeAsync(600);
	expect(saved).toEqual(['Old Harbor plans']);
	// The window goes in the middle of a word.
	input.dispatchEvent(new Event('compositionstart'));
	draft.typed('Old Harbor plans, no');
	draft.follow('The Old Harbor plans');
	saveTyping(true);
	expect(saved.at(-1)).toBe('The Old Harbor plans, no');
	gone();
});

it('keeps the number that is typed: two of them make no third', async () => {
	const saved: string[] = [];
	const draft = new Draft((text) => saved.push(text), { words: false });
	draft.follow('12');
	draft.typed('125');
	draft.follow('13');
	draft.flush();
	expect([draft.text, saved]).toEqual(['125', ['125']]);
	draft.follow('14');
	expect(draft.text).toBe('14');
	await vi.advanceTimersByTimeAsync(5000);
	expect(saved).toHaveLength(1);
});

it('has nothing of what it was for before once it is for something else', async () => {
	const { draft, saved, type } = field();
	draft.follow('Harbor');
	await type(' plans');
	draft.left();
	const count = saved.length;
	draft.begin('Kitchen');
	await type('s');
	draft.follow('Two Kitchen');
	expect(draft.text).toBe('Two Kitchens');
	expect(saved).toHaveLength(count);
});

it('saves an emptied title once it is left, and no sooner', async () => {
	const saved: string[] = [];
	const draft = new Draft((text) => saved.push(text), { title: true });
	draft.follow('Kitchen');
	draft.typed('');
	await vi.advanceTimersByTimeAsync(5000);
	expect(saved).toEqual([]);
	draft.typed('S');
	await vi.advanceTimersByTimeAsync(500);
	expect(saved).toEqual(['S']);
	draft.typed('');
	draft.left();
	expect(saved).toEqual(['S', '']);
	// Emptied, and the window goes.
	draft.follow('Galley');
	draft.typed('');
	await vi.advanceTimersByTimeAsync(500);
	saveTyping(true);
	expect(saved).toEqual(['S', '', '']);
});

it('puts nothing in a title emptied to type another, and keeps what came for it meanwhile', async () => {
	const saved: string[] = [];
	const draft = new Draft((text) => saved.push(text), { title: true });
	draft.follow('Kitchen');
	draft.typed('');
	await vi.advanceTimersByTimeAsync(5000);
	draft.follow('Galley');
	expect(draft.text).toBe('');
	draft.typed('Stove');
	await vi.advanceTimersByTimeAsync(500);
	expect(draft.text).toBe('Galley Stove');
	expect(saved).toEqual(['Galley Stove']);
	// Emptied and left, it is called what someone else calls it now.
	draft.typed('');
	draft.follow('Scullery');
	draft.left();
	// Said to the server too, which may be about to put the two together.
	const names = [draft.text, ...saved].map((s) => s.trim());
	expect(names).toEqual(['Scullery', 'Galley Stove', 'Scullery']);
});

it('leaves a list as it is typed, though it is stored tidied', async () => {
	const parts = (s: string) =>
		s
			.split(',')
			.map((x) => x.trim())
			.filter(Boolean)
			.join(', ');
	const draft = new Draft((text) => draft.follow(parts(text)), {
		same: (a, b) => parts(a) === parts(b)
	});
	draft.typed('Gaff,Lug,');
	await vi.advanceTimersByTimeAsync(500);
	expect(draft.text).toBe('Gaff,Lug,');
	draft.left();
	draft.follow('Gaff');
	expect(draft.text).toBe('Gaff');
});

it('ends a run of typing after its last words are saved, whichever of two fields is left first', () => {
	const said: string[] = [];
	const ends = vi.spyOn(engine, 'typed').mockImplementation(() => void said.push('left'));
	const title = new Draft((text) => said.push(text));
	const about = new Draft((text) => said.push(text));
	const both = [title, about];
	about.typed('The boats');
	for (const field of both) field.left();
	expect(said).toEqual(['The boats', 'left']);
	for (const field of both) field.left();
	expect(ends).toHaveBeenCalledTimes(1);
	ends.mockRestore();
});

it('shows what it begins with, also where the field was emptied a moment ago', () => {
	const { draft } = field();
	const box = { value: '', ownerDocument: {}, addEventListener() {}, removeEventListener() {} };
	draft.begin('A title ty');
	box.value = 'A title ty';
	draft.field(box as unknown as HTMLInputElement);
	// A day that goes on under another ID is empty first, and all at once has its title again.
	draft.follow('');
	expect(box.value).toBe('');
	draft.begin('A title ty');
	expect(box.value).toBe('A title ty');
});
