// A new note's text while it is typed in a plain field, before the editor has
// loaded: it is kept as the same live document the editor opens (docs.ts), without
// loading Yjs for it. Each line is a paragraph. take() gives what changed since the
// last time as a Yjs update (its first encoding), so that the words are rows of the
// note from the first letter, and the editor and other devices merge them like any.
import { FRAGMENT } from './liveBody';
import { toBase64 } from './base64';

/** What Yjs calls the kinds of content, and of shared types, written here. */
const STRING = 4;
const TYPE = 7;
const XML_ELEMENT = 3;
const XML_TEXT = 6;
const HAS_ORIGIN = 0x80;
const HAS_RIGHT_ORIGIN = 0x40;

class Bytes {
	readonly out: number[] = [];
	uint(n: number) {
		while (n > 127) {
			this.out.push((n % 128) | 128);
			n = Math.floor(n / 128);
		}
		this.out.push(n);
	}
	text(s: string) {
		const bytes = new TextEncoder().encode(s);
		this.uint(bytes.length);
		for (const b of bytes) this.out.push(b);
	}
}

/** A paragraph: the clocks of its element, of the text in it, and of each UTF-16 unit of that. */
interface Line {
	element: number;
	text: number;
	units: number[];
	says: string;
}

/** Where a new item goes: between two others, or alone in what it is part of. */
interface Between {
	left: number | null;
	right: number | null;
	/** The clock of the type it is in, or null for the document itself. */
	parent: number | null;
}

/** Whether a string can't be cut here: in the middle of a character of two units. */
const insideCharacter = (s: string, at: number) =>
	at > 0 && /[\ud800-\udbff]/.test(s[at - 1]) && /[\udc00-\udfff]/.test(s[at] ?? '');

/** The part of two strings that differs: how much is the same before it and after it. */
function differs(a: string, b: string): { from: number; end: number } {
	const most = Math.min(a.length, b.length);
	let from = 0;
	while (from < most && a[from] === b[from]) from++;
	while (insideCharacter(a, from) || insideCharacter(b, from)) from--;
	let end = 0;
	while (end < most - from && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
	while (end > 0 && (insideCharacter(a, a.length - end) || insideCharacter(b, b.length - end)))
		end--;
	return { from, end };
}

export class PlainDoc {
	/** The Yjs client it is written as. */
	readonly client: number;
	#lines: Line[] = [];
	#clock = 0;
	/** What take() has not given yet: the items, one after another, and the clocks taken out. */
	#items: Bytes[] = [];
	#from = 0;
	#gone: { at: number; length: number }[] = [];

	constructor(client = crypto.getRandomValues(new Uint32Array(1))[0]) {
		this.client = client;
	}

	get text(): string {
		return this.#lines.map((l) => l.says).join('\n');
	}

	/** Has the document say this. */
	set(text: string) {
		const next = text === '' ? [] : text.split('\n');
		const now = this.#lines;
		let from = 0;
		while (from < now.length && from < next.length && now[from].says === next[from]) from++;
		let end = 0;
		while (
			end < now.length - from &&
			end < next.length - from &&
			now[now.length - 1 - end].says === next[next.length - 1 - end]
		)
			end++;
		const old = now.slice(from, now.length - end);
		const fresh = next.slice(from, next.length - end);
		const kept = Math.min(old.length, fresh.length);
		for (let i = 0; i < kept; i++) this.#edit(old[i], fresh[i]);
		for (const line of old.slice(kept)) this.#drop(line);
		now.splice(from + kept, old.length - kept);
		for (let i = kept; i < fresh.length; i++) {
			const at = from + i;
			now.splice(at, 0, this.#line(fresh[i], now[at - 1]?.element, now[at]?.element));
		}
	}

	/** What changed since the last time, as a row's data, or null if nothing did. */
	take(): string | null {
		if (!this.#items.length && !this.#gone.length) return null;
		const update = new Bytes();
		if (this.#items.length) {
			update.uint(1);
			update.uint(this.#items.length);
			update.uint(this.client);
			update.uint(this.#from);
			for (const item of this.#items) for (const b of item.out) update.out.push(b);
		} else update.uint(0);
		if (this.#gone.length) {
			update.uint(1);
			update.uint(this.client);
			update.uint(this.#gone.length);
			for (const { at, length } of this.#gone.sort((a, b) => a.at - b.at)) {
				update.uint(at);
				update.uint(length);
			}
		} else update.uint(0);
		this.#items = [];
		this.#gone = [];
		this.#from = this.#clock;
		return toBase64(Uint8Array.from(update.out));
	}

	#item(kind: number, { left, right, parent }: Between, length: number): Bytes {
		const item = new Bytes();
		item.out.push(
			kind | (left === null ? 0 : HAS_ORIGIN) | (right === null ? 0 : HAS_RIGHT_ORIGIN)
		);
		for (const id of [left, right])
			if (id !== null) {
				item.uint(this.client);
				item.uint(id);
			}
		// Only one with nobody beside it says what it is part of.
		if (left === null && right === null) {
			item.uint(parent === null ? 1 : 0);
			if (parent === null) item.text(FRAGMENT);
			else {
				item.uint(this.client);
				item.uint(parent);
			}
		}
		this.#items.push(item);
		this.#clock += length;
		return item;
	}

	#line(says: string, left: number | undefined, right: number | undefined): Line {
		const element = this.#clock;
		const item = this.#item(TYPE, { left: left ?? null, right: right ?? null, parent: null }, 1);
		item.uint(XML_ELEMENT);
		item.text('paragraph');
		const text = this.#clock;
		this.#item(TYPE, { left: null, right: null, parent: element }, 1).uint(XML_TEXT);
		const line: Line = { element, text, units: [], says };
		this.#insert(line, 0, says);
		return line;
	}

	#insert(line: Line, at: number, says: string) {
		if (!says) return;
		const first = this.#clock;
		this.#item(
			STRING,
			{ left: line.units[at - 1] ?? null, right: line.units[at] ?? null, parent: line.text },
			says.length
		).text(says);
		line.units.splice(at, 0, ...Array.from({ length: says.length }, (_, i) => first + i));
	}

	#edit(line: Line, says: string) {
		const { from, end } = differs(line.says, says);
		for (const at of line.units.splice(from, line.says.length - end - from)) this.#lose(at);
		this.#insert(line, from, says.slice(from, says.length - end));
		line.says = says;
	}

	#drop(line: Line) {
		this.#lose(line.element);
		this.#lose(line.text);
		for (const at of line.units) this.#lose(at);
	}

	/** Takes one clock out, with the one before it where they follow on. */
	#lose(at: number) {
		const last = this.#gone.at(-1);
		if (last && last.at + last.length === at) last.length++;
		else this.#gone.push({ at, length: 1 });
	}
}
