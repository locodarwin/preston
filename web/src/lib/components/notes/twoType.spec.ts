// Two people who type in one field at once, each on their own device, with the server between
// them: the words of each stand whole beside the other's, and the cursors stay where they type.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mergeWords, type Stretch } from '../../mergeWords';
import { settled } from '../../sync/settled';
import { Draft } from './draft.svelte';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

interface Op {
	was: string;
	text: string;
	own: Stretch;
	clock: number;
	isSent?: boolean;
}

/** The server's row, and all who have it open. An edit is put together with what is there (words.go). */
class Server {
	clock = 0;
	people: Person[] = [];
	constructor(public text: string) {}
	take(op: Op) {
		const both = mergeWords(op.was, op.text, this.text, op.own);
		if (both === this.text && op.clock <= this.clock) return;
		if (both !== op.text || op.clock <= this.clock)
			this.clock = Math.max(op.clock, this.clock) + 0.01;
		else this.clock = op.clock;
		this.text = both;
		for (const p of this.people) p.hears(both, this.clock);
	}
}

class Person {
	row: { text: string; clock: number };
	outbox: Op[] = [];
	input;
	draft: Draft;
	timer: ReturnType<typeof setTimeout> | undefined;
	since = 0;
	waiting: (() => void)[] = [];
	constructor(
		readonly server: Server,
		readonly late: number,
		options = {}
	) {
		this.row = { text: server.text, clock: 0 };
		server.people.push(this);
		const input = Object.assign(new EventTarget(), {
			...{ value: '', selectionStart: 0, selectionEnd: 0, selectionDirection: 'none' },
			...{ scrollTop: 0, scrollLeft: 0, ownerDocument: { activeElement: null as unknown } },
			setSelectionRange(a: number, b: number) {
				[input.selectionStart, input.selectionEnd] = [a, b];
			}
		});
		this.input = input;
		this.draft = new Draft((text, was, own) => this.save(text.trim(), was.trim(), own), options);
		vi.spyOn(settled, 'wait').mockImplementation(
			() => new Promise((ok) => server.people.forEach((p) => p.waiting.push(ok)))
		);
		this.draft.field(input as unknown as HTMLInputElement);
		this.draft.follow(server.text);
		input.ownerDocument.activeElement = input;
	}
	sent: number[] = [];
	save(text: string, was: string, own: Stretch) {
		const now = Date.now();
		const last = this.outbox.at(-1);
		if (last && !last.isSent && last.text === was) Object.assign(last, { text, clock: now });
		else this.outbox.push({ was, text, own, clock: now });
		this.row = { text, clock: now };
		this.draft.follow(text);
		this.since ||= now;
		clearTimeout(this.timer);
		this.timer = setTimeout(
			() => this.send(),
			Math.max(0, Math.min(1000, this.since + 5000 - now))
		);
	}
	send() {
		this.since = 0;
		this.sent.push(Date.now());
		const ops = this.outbox.filter((op) => !op.isSent);
		for (const op of ops) op.isSent = true;
		setTimeout(() => {
			for (const op of ops) this.server.take({ ...op });
			setTimeout(() => {
				this.outbox = this.outbox.filter((op) => !ops.includes(op));
				setTimeout(
					() => {
						const { people } = this.server;
						// Whichever of them asked: both have had all answers.
						if (people.every((p) => !p.outbox.length))
							for (const p of people) p.waiting.splice(0).forEach((ok) => ok());
					},
					100 + 2 * this.late
				);
			}, this.late);
		}, this.late);
	}
	hears(text: string, clock: number) {
		setTimeout(() => {
			if (clock <= this.row.clock) return;
			this.row = { text, clock };
			settled.sent = this.sent;
			this.draft.follow(text);
		}, this.late);
	}
	put(at: number) {
		this.input.setSelectionRange(at, at);
	}
	async type(words: string, every: number) {
		for (const letter of words) {
			const { value, selectionStart: at, selectionEnd: end } = this.input;
			this.input.value = value.slice(0, at) + letter + value.slice(end);
			this.put(at + 1);
			this.draft.typed(this.input.value);
			await vi.advanceTimersByTimeAsync(0);
			await new Promise<void>((ok) => setTimeout(ok, every));
		}
	}
}

/** Has two type at once, and gives what the server and both of them have in the end. */
async function together(
	start: string,
	[at, bt]: number[],
	[mine, theirs]: string[],
	[late, lateToo, every, everyToo]: number[]
) {
	const server = new Server(start);
	const [a, b] = [new Person(server, late), new Person(server, lateToo)];
	a.put(at);
	b.put(bt);
	const done = Promise.all([a.type(mine, every), b.type(theirs, everyToo)]);
	await vi.advanceTimersByTimeAsync(30_000);
	await done;
	for (const { draft } of [a, b]) draft.left();
	await vi.advanceTimersByTimeAsync(20_000);
	return [server.text, a.input.value, b.input.value];
}
const inOrder = (text: string) => text.split(/\s+/).filter(Boolean).sort().join(' ');

it('two who type in one place each have their words whole, whatever the pace', async () => {
	let n = 7919;
	const next = (most: number) => (n = (n * 48271) % 2147483647) % most;
	for (let run = 0; run < 300; run++) {
		const start = ['', 'Harbor', 'Harbor plans', 'Harbor plans for May'][next(4)];
		// Before a word, after one, or at the end: both in the same place, mostly.
		const spots = [...start].flatMap((c, i) => (i && c !== ' ' && start[i - 1] !== ' ' ? [] : [i]));
		spots.push(start.length);
		const at = spots[next(spots.length)];
		const bt = next(3) ? at : spots[next(spots.length)];
		const typed = (at: number, words: string) =>
			(at && start[at - 1] !== ' ' ? ' ' : '') +
			words +
			(at < start.length && start[at] !== ' ' ? ' ' : '');
		const [w1, w2] = [
			['tall ships at sea', 'deep water in the bay'],
			['tide', 'tall']
		][next(2)];
		const pace = [20 + next(500), 20 + next(500), 60 + next(300), 60 + next(300)];
		const all = await together(start, [at, bt], [typed(at, w1), typed(bt, w2)], pace);
		const said = `run ${run}, "${start}" at ${at} and ${bt}, ${pace}: ${all.join(' | ')}`;
		expect(new Set(all).size, said).toBe(1);
		expect(inOrder(all[0]), said).toBe(inOrder(`${start} ${w1} ${w2}`));
		expect(all[0].includes(w1) && all[0].includes(w2), said).toBe(true);
	}
});

it('the next letter is not one with the word that someone else put after the cursor', () => {
	const server = new Server('Harbor');
	const me = new Person(server, 0);
	me.put(6);
	const type = (letters: string) => {
		for (const letter of letters) {
			const { value, selectionStart: at } = me.input;
			me.input.value = value.slice(0, at) + letter + value.slice(at);
			me.put(at + 1);
			me.draft.typed(me.input.value);
		}
	};
	type(' tall ');
	me.draft.flush();
	me.draft.follow('Harbor tall deep water');
	type('s');
	expect([me.input.value, me.input.selectionStart]).toEqual(['Harbor tall s deep water', 13]);
	// Nothing typed yet, in an empty field.
	const other = new Person(new Server(''), 0);
	other.draft.follow('tall');
	other.input.value = 'd' + other.input.value;
	other.put(1);
	other.draft.typed(other.input.value);
	expect(other.input.value).toBe('d tall');
	other.draft.left();
	expect(other.input.value).toBe('d tall');
});
