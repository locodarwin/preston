// A document's own copy for its Markdown view. The view writes a whole
// document at a time, from the text as it was when it was last read. Written
// straight into the note, that would take out whatever came in since: what
// someone else typed, or this person in another window. So it is written into a
// copy as old as that text, as another device would have it, and only what
// changed there goes to the note, which puts the two together as it does what
// any two devices send.
import { ySyncPluginKey, yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import type { JSONContent } from '@tiptap/core';
import { Fragment, type Node, type Schema } from '@tiptap/pm/model';
import { Transform } from '@tiptap/pm/transform';
import * as Y from 'yjs';
import { gainedBy } from '../livetext/follow';
import { writeText } from '../livetext/write';
import { placeIn as byWords } from '../mergeWords';
import { FRAGMENT } from '../sync/liveBody';
import { lines, tokens, wordDiff } from '../wordDiff';

export class MarkdownCopy {
	#copy = new Y.Doc();

	/** A copy of the note as it is now. */
	constructor(
		readonly note: Y.Doc,
		readonly schema: Schema
	) {
		this.catchUp();
	}

	/** Takes in what the note has gained: only with the view's text read again too. */
	catchUp() {
		Y.applyUpdate(this.#copy, Y.encodeStateAsUpdate(this.note, Y.encodeStateVector(this.#copy)));
	}

	/**
	 * Makes the copy say this, and sends the note what that changed, as an edit of this
	 * person's. A line is told by its words, wherever it is now (livetext/write.ts). The
	 * editor's own way goes by the lines' order from the first that is new, and an empty line
	 * can put it out: what someone else types meanwhile then comes in another line than theirs.
	 */
	write(json: JSONContent) {
		const { schema } = this;
		const before = Y.encodeStateVector(this.#copy);
		const empty = schema.topNodeType.createAndFill()!;
		// Put in as the editor puts in a whole text, which fits it to what a note can hold.
		const said = json.content?.length ? fit(json, schema) : empty;
		const { doc } = new Transform(empty).replaceWith(0, empty.content.size, said.content);
		const note = this.#copy.getXmlFragment(FRAGMENT);
		this.#copy.transact((tr) => {
			writeText(note, withEmptyEnd(doc, emptyAtEnd(note)));
			// A text that was emptied beside a picture or a line break goes. Two who write in
			// that line would have words of it twice, or lose some. What someone was typing in
			// it just then goes to their Recovered text.
			for (const text of tr.changed.keys()) {
				const line = text.parent;
				if (!(text instanceof Y.XmlText) || text.length) continue;
				if (line instanceof Y.XmlElement && line.length > 1)
					line.delete(line.toArray().indexOf(text));
			}
		});
		// The origin the editor's own typing has, so that Undo takes it back.
		const update = gainedBy(note, before, this.note.getXmlFragment(FRAGMENT));
		Y.applyUpdate(this.note, update, ySyncPluginKey);
	}

	destroy() {
		this.#copy.destroy();
	}
}

/** How many empty lines a note ends in. Its Markdown doesn't have them. */
function emptyAtEnd(note: Y.XmlFragment): number {
	const all = note.toArray();
	const isEmpty = (n: (typeof all)[number]) =>
		n instanceof Y.XmlElement &&
		n.nodeName === 'paragraph' &&
		n.toArray().every((t) => t instanceof Y.XmlText && !t.length);
	return all.length - 1 - all.findLastIndex((n) => !isEmpty(n));
}
/** Those lines stay: someone may be about to write in one, or have begun to. */
function withEmptyEnd(doc: Node, count: number): Node {
	const isEmpty = (n: Node) => n.type.name === 'paragraph' && !n.content.size;
	let had = 0;
	while (had < doc.childCount && isEmpty(doc.child(doc.childCount - 1 - had))) had++;
	const more = Array.from({ length: Math.max(0, count - had) }, () =>
		doc.type.schema.nodes.paragraph.create()
	);
	return more.length ? doc.copy(doc.content.append(Fragment.from(more))) : doc;
}

/**
 * What was read as Markdown, as nodes the note can hold: loose words between blocks as a
 * paragraph, and an empty one where a list item begins with something else. The editor would
 * delete such an item, or the whole list, as something that can't be shown.
 */
function fit(json: JSONContent, schema: Schema): Node {
	const type = schema.nodes[json.type!];
	if (!json.content || !type) return schema.nodeFromJSON(json);
	const content: Node[] = [];
	let words: Node[] = [];
	const end = () => {
		if (words.length) content.push(schema.nodes.paragraph.create(null, words));
		words = [];
	};
	for (const child of json.content) {
		const node = fit(child, schema);
		if (node.isInline && !type.inlineContent) words.push(node);
		else {
			end();
			content.push(node);
		}
	}
	end();
	return type.createAndFill(json.attrs, content) ?? type.create(json.attrs, content);
}

/** A text kept whole, such as a template's, with what two people did to `base` at once put together. */
export function putTogether(
	schema: Schema,
	base: JSONContent,
	mine: JSONContent,
	theirs: JSONContent
): JSONContent {
	const both = new Y.Doc();
	new MarkdownCopy(both, schema).write(base);
	const copy = new MarkdownCopy(both, schema);
	new MarkdownCopy(both, schema).write(theirs);
	copy.write(mine);
	return yXmlFragmentToProsemirrorJSON(both.getXmlFragment(FRAGMENT)) as JSONContent;
}

/** A stretch of a text that another stands for in the other one. */
interface Hunk {
	from: number;
	to: number;
	put: string;
}
function hunks(before: string, after: string, by = tokens): Hunk[] {
	const out: Hunk[] = [];
	let at = 0;
	let open: Hunk | undefined;
	for (const { kind, text } of wordDiff(before, after, by)) {
		if (kind === 'same') open = undefined;
		else {
			if (!open) out.push((open = { from: at, to: at, put: '' }));
			if (kind === 'added') open.put += text;
			else open.to += text.length;
		}
		if (kind !== 'added') at += text.length;
	}
	return out;
}
/**
 * By lines, of texts that end in one. Those with only empty lines between them are one: the
 * empty lines of a note are all alike, and don't tell which paragraph is which.
 */
function byLines(before: string, after: string): Hunk[] {
	const out: Hunk[] = [];
	for (const h of hunks(before, after, lines)) {
		const last = out.at(-1);
		const between = last && before.slice(last.to, h.from);
		if (!last || between!.trim()) out.push(h);
		else {
			last.put += between + h.put;
			last.to = h.to;
		}
	}
	return out;
}

/**
 * Where a place in a text is once another has taken its place: in the same line, and in one
 * that was changed too, by the words around it.
 */
export function placeIn(before: string, after: string, pos: number): number {
	const at = byLine(before, after, pos);
	// A line's end is one with the spaces before it. After the last word of a line, the cursor
	// does not go to the start of the next one.
	const isAtEnd =
		/\S[^\S\n]*$/.test(before.slice(0, pos)) && /^[^\S\n]*(\n|$)/.test(before.slice(pos));
	return isAtEnd && after[at - 1] === '\n' ? after.slice(0, at).trimEnd().length : at;
}
function byLine(before: string, after: string, pos: number): number {
	let by = 0;
	// So that the last line is the same one with others under it.
	for (const h of byLines(`${before}\n`, `${after}\n`)) {
		if (h.from > pos) break;
		if (pos < h.to) {
			const was = `${before}\n`.slice(h.from, h.to);
			by += h.from + byWords(was, h.put, pos - h.from) - pos;
			break;
		}
		by += h.put.length - (h.to - h.from);
	}
	return Math.min(pos + by, after.length);
}

/** `base` between two places, with these done to it. */
function done(base: string, by: Hunk[], from: number, to: number): string {
	let out = '';
	for (const h of by) {
		out += base.slice(from, h.from) + h.put;
		from = h.to;
	}
	return out + base.slice(from, to);
}
/** A text with what two did to it. `clash` is what is there where both changed the same. */
function both(
	base: string,
	mine: Hunk[],
	theirs: Hunk[],
	clash: (base: string, mine: string, theirs: string) => string
): string {
	const isPut = (h: Hunk) => h.to === h.from;
	// What was only put in goes before what stands for something there.
	const all = [...theirs, ...mine].sort(
		(a, b) => a.from - b.from || Number(isPut(b)) - Number(isPut(a))
	);
	let out = '';
	let at = 0;
	for (let i = 0; i < all.length;) {
		const { from } = all[i];
		let { to } = all[i];
		const here = [all[i++]];
		while (i < all.length && all[i].from < to) {
			to = Math.max(to, all[i].to);
			here.push(all[i++]);
		}
		const [m, t] = [mine, theirs].map((side) => here.filter((h) => side.includes(h)));
		const said = [m, t].map((by) => done(base, by, from, to));
		out += base.slice(at, from);
		out += !m.length
			? said[1]
			: !t.length
				? said[0]
				: clash(base.slice(from, to), said[0], said[1]);
		at = to;
	}
	return out + base.slice(at);
}

/**
 * The Markdown as it was typed, with what came in since: `was` is how the note writes what was
 * typed, and `now` what it says with the rest. What nobody else changed stays as it was typed,
 * and where both changed the same words it is as the note writes it. With `lessOfIt`, so are
 * the lines that someone else changed and those next to them.
 */
export function takeIn(typed: string, was: string, now: string, lessOfIt = false): string {
	const [base, my, their] = [was, typed, now].map((text) => `${text}\n`);
	const theirs = byLines(base, their);
	const isApart = (h: Hunk) =>
		theirs.every((t) => base.slice(Math.min(h.to, t.to), Math.max(h.from, t.from)).trim());
	const mine = byLines(base, my).filter((h) => !lessOfIt || isApart(h));
	return both(base, mine, theirs, (base, mine, theirs) =>
		both(base, hunks(base, mine), hunks(base, theirs), (_, __, theirs) => theirs)
	).slice(0, -1);
}
