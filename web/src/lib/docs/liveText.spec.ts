// Two people who begin to write in the same empty line at once, each hearing of the
// other's letters a little late: every letter is there once, and each one's in order.
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { headless, type Headless } from './headless';

const p = (text = '') => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] });
const [ONE, TWO] = ['abcdef', '123456'];

/** Two people in a note, whose letters take `lag` keys to reach the other. */
function two(lag: number) {
	const [a, b] = [1, 2].map((id) => {
		const doc = new Y.Doc();
		doc.clientID = id;
		return headless(doc);
	});
	let now = 0;
	const way: { at: number; to: Headless; u: Uint8Array }[] = [];
	for (const [from, to] of [
		[a, b],
		[b, a]
	])
		from.doc.on('update', (u: Uint8Array, origin: unknown) => {
			if (origin !== 'heard') way.push({ at: now + lag, to, u });
		});
	const pass = (keys: number) => {
		now += keys;
		while (way.length && way[0].at <= now) {
			const { to, u } = way.shift()!;
			Y.applyUpdate(to.doc, u, 'heard');
		}
	};
	return { a, b, pass };
}
/** What of a text is one person's. */
const of = (text: string, all: string) => [...text].filter((c) => all.includes(c)).join('');

const LINES: Record<string, (h: Headless) => unknown> = {
	'a new line': (h) => h.press('Enter'),
	'a table cell': (h) => h.editor.commands.insertTable({ rows: 2, cols: 2 }),
	'a new list item': (h) => {
		h.editor.commands.toggleBulletList();
		h.press('Enter');
	},
	'a line emptied': (h) => h.press('Backspace')
};

describe('two people begin to write in the same line', () => {
	for (const [name, make] of Object.entries(LINES))
		it(name, () => {
			for (const lag of [0, 1, 2, 3, 5, 100])
				for (const then of ['nothing', 'Enter elsewhere', 'undo and redo']) {
					const { a, b, pass } = two(lag);
					a.editor.commands.setContent({ type: 'doc', content: [p('Top'), p('X')] });
					a.editor.commands.setTextSelection(7);
					make(a);
					pass(1000);
					b.editor.commands.setTextSelection(a.editor.state.selection.from);
					a.undo.stopCapturing();
					for (let i = 0; i < ONE.length; i++) {
						a.type(ONE[i]);
						pass(1);
						b.type(TWO[i]);
						pass(1);
					}
					if (then === 'Enter elsewhere') {
						a.editor.commands.setTextSelection(2);
						a.press('Enter');
					}
					pass(1000);
					if (then === 'undo and redo') {
						a.press('Mod-z');
						pass(1000);
						expect(of(a.text(), ONE), `lag ${lag}`).toBe('');
						expect(of(b.text(), TWO), `lag ${lag}`).toBe(TWO);
						a.press('Mod-y');
						pass(1000);
					}
					const what = `lag ${lag}, then ${then}`;
					expect(a.text(), what).toBe(b.text());
					expect(of(a.text(), ONE), what).toBe(ONE);
					expect(of(a.text(), TWO), what).toBe(TWO);
				}
		});

	it('a line the server made, which has no text until then, with an Enter elsewhere', () => {
		const { a, b, pass } = two(5);
		const frag = a.doc.getXmlFragment('default');
		const line = new Y.XmlElement('paragraph');
		const top = new Y.XmlElement('paragraph');
		top.insert(0, [new Y.XmlText('Top')]);
		a.doc.transact(() => frag.insert(0, [top, line]));
		pass(1000);
		for (const h of [a, b]) h.editor.commands.setTextSelection(6);
		a.type('one ');
		b.type('two ');
		// The other's words are here, and that they are one text now is not.
		pass(5);
		a.editor.commands.setTextSelection(2);
		a.press('Enter');
		pass(1000);
		expect(
			a
				.text()
				.match(/one|two/g)!
				.sort()
		).toEqual(['one', 'two']);
		expect(b.text()).toBe(a.text());
	});
});
