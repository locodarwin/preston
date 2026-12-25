// Two people at one note, each without hearing the other for a while. Whatever one does to a
// line, every word the other typed in it is there after, once, where it was typed.
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import type { JSONContent } from '@tiptap/core';
import { headless, type Headless } from '../docs/headless';
import { MarkdownCopy } from '../docs/markdownCopy';
import { dice } from '../docs/undoRuns';
import { FRAGMENT } from '../sync/liveBody';
import { receive } from '../sync/lost';
import { seeTo, type Left } from './follow';
import { movesOf } from './moves';

const p = (text = ''): JSONContent => ({
	type: 'paragraph',
	content: text ? [{ type: 'text', text }] : []
});
const li = (...content: JSONContent[]) => ({ type: 'listItem', content });
const list = (...items: JSONContent[]) => ({ type: 'bulletList', content: items });

/** Somebody's editor, and what it hears. */
class Person {
	readonly at: Headless;
	readonly doc = new Y.Doc();
	readonly clients = new Set<number>();
	left: Left[] = [];
	lost: string[] = [];
	constructor(id: number) {
		this.doc.clientID = id;
		this.at = headless(this.doc);
		this.doc.on('update', (update: Uint8Array, origin: unknown) => {
			if (origin !== 'heard')
				for (const { id } of Y.decodeUpdate(update).structs) this.clients.add(id.client);
		});
	}
	hear(update: Uint8Array) {
		const is = (client: number) => this.clients.has(client);
		const send = (moved: Uint8Array) => {
			for (const { id } of Y.decodeUpdate(moved).structs) this.clients.add(id.client);
		};
		const leave = (left: Left) => void this.left.push(left);
		const lost = receive(this.doc, update, 'heard', { is, send, leave });
		this.lost.push(...lost.filter((d) => is(d.client)).map((d) => d.text));
	}
	/** Puts the cursor in a line, so many letters in or at its end. */
	go(line: number, letter = 1e9) {
		const at: [number, number][] = [];
		this.at.editor.state.doc.descendants((node, pos) => {
			if (node.isTextblock) at.push([pos + 1, node.content.size]);
			return !node.isTextblock;
		});
		this.at.editor.commands.setTextSelection(at[line][0] + Math.min(letter, at[line][1]));
	}
	/** Changes the note as text, as the Markdown view does. */
	markdown(change: (md: string) => string) {
		const { editor } = this.at;
		const copy = new MarkdownCopy(this.doc, editor.schema);
		copy.write(editor.markdown!.parse(change(editor.getMarkdown())));
		copy.destroy();
	}
	get lines() {
		return this.at.text().split('\n');
	}
}
function meet(...people: Person[]) {
	for (let i = 0; i < 4; i++) {
		const all = people.map((one) => Y.encodeStateAsUpdate(one.doc));
		for (const one of people) all.forEach((u, k) => people[k] !== one && one.hear(u));
	}
}
function people(n: number, ...content: JSONContent[]): Person[] {
	const all = Array.from({ length: n }, (_, i) => new Person(i + 1));
	all[0].at.editor.commands.setContent({ type: 'doc', content });
	meet(...all);
	return all;
}
const TEXT = [p('First line.'), p('The tide was out, and out 🙂 it went.'), p('Last line.')];

const CHANGES: Record<string, (one: Person) => unknown> = {
	'Enter in the first half': (a) => (a.go(1, 8), a.at.press('Enter')),
	'Enter in the second half': (a) => (a.go(1, 26), a.at.press('Enter')),
	'Enter at the start': (a) => (a.go(1, 0), a.at.press('Enter')),
	'a line break': (a) => (a.go(1, 9), a.at.press('Shift-Enter')),
	'a picture': (a) => (
		a.go(1, 9),
		a.at.editor.commands.insertContent({ type: 'image', attrs: { src: '/x.png' } })
	),
	'joined to the line before': (a) => (
		a.go(1, 0),
		a.at.press('Backspace') || a.at.editor.commands.joinBackward()
	),
	'a heading': (a) => (a.go(1), a.at.editor.commands.toggleHeading({ level: 2 })),
	'a list': (a) => (a.go(1), a.at.editor.commands.toggleBulletList()),
	'a quote': (a) => (a.go(1), a.at.editor.commands.toggleBlockquote()),
	code: (a) => (a.go(1), a.at.editor.commands.toggleCodeBlock()),
	'a heading in the Markdown view': (a) => a.markdown((md) => md.replace('The', '## The')),
	'in two in the Markdown view': (a) => a.markdown((md) => md.replace('was out', 'was\n\nout'))
};

describe('somebody types in a line', () => {
	for (const [name, change] of Object.entries(CHANGES))
		it(`that becomes: ${name}`, () => {
			for (const [ids, letter] of [0, 4, 12, 26, 99].flatMap((n) => [
				[[0, 1], n] as const,
				[[1, 0], n] as const
			])) {
				const both = people(2, ...TEXT);
				const [a, b] = ids.map((i) => both[i]);
				b.go(1, letter);
				b.at.type('NEW');
				const typed = b.lines.join('');
				change(a);
				meet(a, b);
				expect(b.at.text()).toBe(a.at.text());
				// All as it was typed, but for where the lines end.
				const said = a.lines.join('').replace(/[\s*]/g, '');
				expect(said, `at ${letter}`).toBe(typed.replace(/\s/g, ''));
				expect(b.lost).toEqual([]);
			}
		});

	it('in a list, that is moved in or gets a line before it', () => {
		const text = [list(li(p('One milk')), li(p('Two eggs'), list(li(p('Three hens')))))];
		for (const press of ['Tab', 'Enter'])
			for (const line of [1, 2]) {
				const [a, b] = people(2, ...text);
				b.go(line, 5);
				b.at.type('NEW');
				a.go(1, press === 'Enter' ? 0 : 3);
				a.at.press(press);
				meet(a, b);
				expect(a.at.text()).toBe(b.at.text());
				expect(a.lines.filter((l) => l).length).toBe(3);
				expect(a.at.text().match(/NEW/g)).toEqual(['NEW']);
			}
	});

	it('and keeps its bold and links', () => {
		const [a, b] = people(2, ...TEXT);
		b.go(1);
		b.at.editor.commands.insertContent({ type: 'text', text: 'NEW', marks: [{ type: 'bold' }] });
		a.go(1);
		a.at.editor.commands.toggleHeading({ level: 2 });
		meet(a, b);
		expect(a.at.editor.getMarkdown()).toContain('went.**NEW**');
	});

	it('while a third makes it a list', () => {
		const [a, b, c] = people(3, ...TEXT);
		b.go(1, 4);
		b.at.type('NEW');
		a.go(1);
		a.at.editor.commands.toggleHeading({ level: 2 });
		c.go(1);
		c.at.editor.commands.toggleBulletList();
		meet(a, b, c);
		meet(a, b, c);
		expect(new Set([a, b, c].map((x) => x.at.text())).size).toBe(1);
		expect(a.at.text().match(/NEWtide was out/g)).toHaveLength(1);
		expect(a.at.text().match(/it went/g)).toHaveLength(1);
	});

	it('and is told when the line was deleted for good', () => {
		const [a, b] = people(2, ...TEXT);
		b.go(1, 4);
		b.at.type('NEW');
		a.doc.getXmlFragment(FRAGMENT).delete(1, 1);
		meet(a, b);
		expect(b.lost).toEqual(['NEWtide']);
	});

	it('and goes away before hearing of it: another device sees to the words', () => {
		for (const change of ['a heading', 'joined to the line before']) {
			for (const isHere of [true, false]) {
				const [a, b, c] = people(3, ...TEXT);
				b.go(1, 4);
				b.at.type('NEW');
				if (isHere) c.hear(Y.encodeStateAsUpdate(b.doc));
				CHANGES[change](a);
				c.hear(Y.encodeStateAsUpdate(a.doc));
				c.hear(Y.encodeStateAsUpdate(b.doc));
				if (change === 'a heading') expect(c.at.text()).not.toContain('NEW');
				c.doc.transact(() => seeTo(c.doc.getXmlFragment(FRAGMENT), c.left));
				expect(c.at.text().match(/The NEWtide/g)).toHaveLength(1);
				// And back after all, there is nothing left to do.
				meet(a, b, c);
				expect(b.at.text()).toBe(c.at.text());
				expect(b.at.text().match(/NEW/g)).toHaveLength(1);
			}
		}
	});
});

describe('two people do the same to a line', () => {
	const pairs = ['Enter in the first half', 'a heading', 'a list', 'a quote'];
	pairs.push('a heading in the Markdown view', 'in two in the Markdown view');
	for (const one of pairs)
		it(`and it is there once: ${one}`, () => {
			for (const other of pairs) {
				const [a, b] = people(2, ...TEXT);
				CHANGES[one](a);
				b.go(1);
				b.at.type('NEW');
				CHANGES[other](b);
				meet(a, b);
				expect(a.at.text()).toBe(b.at.text());
				for (const word of ['tide', 'went', 'NEW', 'First', 'Last'])
					expect(a.at.text().split(word), `${other}: ${word}`).toHaveLength(2);
			}
		});

	it('and it is there once though the one whose line is second is away', () => {
		const [a, b] = people(2, ...TEXT);
		for (const one of [a, b]) CHANGES['a heading'](one);
		const [first, second] = [a, b].map((one) => Y.encodeStateAsUpdate(one.doc));
		a.hear(second);
		expect(a.lines.filter((l) => l.startsWith('The tide'))).toHaveLength(2);
		seeTo(a.doc.getXmlFragment(FRAGMENT), a.left);
		expect(a.lines.filter((l) => l.startsWith('The tide'))).toHaveLength(1);
		b.hear(first);
		meet(a, b);
		expect(b.lines.filter((l) => l.startsWith('The tide'))).toHaveLength(1);
	});

	it('and a line that somebody meant to have twice stays', () => {
		const [a, b] = people(2, p('Tea'), p('Tea'), p('End'));
		a.go(2);
		a.at.press('Enter');
		a.at.type('Tea');
		b.go(0);
		b.at.press('Enter');
		b.at.type('Tea');
		meet(a, b);
		expect(a.lines.filter((l) => l === 'Tea')).toHaveLength(4);
	});
});

it('comes to an end when both hear each other at the same moment', () => {
	const kinds = ['a heading', 'a list', 'a line break', 'a picture', 'Enter in the first half'];
	const d = dice(7);
	for (let i = 0; i < 40; i++) {
		const both = people(2, ...TEXT);
		both.forEach((one, k) => {
			CHANGES[d.pick(kinds)](one);
			one.go(d.upTo(2), d.upTo(4));
			one.at.type(`NEW${k} `);
			CHANGES[d.pick(kinds)](one);
		});
		meet(...both);
		meet(...both);
		const size = movesOf(both[0].doc.getXmlFragment(FRAGMENT)).size;
		meet(...both);
		expect(movesOf(both[0].doc.getXmlFragment(FRAGMENT)).size).toBe(size);
		expect(both[0].at.text()).toBe(both[1].at.text());
		const said = both[0].at.text().replace(/[\s*]/g, '');
		for (const word of ['NEW0', 'NEW1']) expect(said.split(word), `${i}: ${said}`).toHaveLength(2);
	}
});
