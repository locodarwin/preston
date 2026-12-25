// The notes' editor and the live document say the same, whoever writes and undoes, each
// hearing of the other's letters a little late.
//
// One thing is allowed for, and only this: when two people begin at once in an empty line
// that has had no words yet, each makes a text in it, and the editor makes one of the two
// by copying. Letters of that line can then be there twice, or in another order. None may
// be gone, nowhere else in the note may change, and both must see the same. An Enter
// anywhere while the two texts are still there writes that line again, and can double it too.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { undo as libraryUndo } from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import { writeText } from '../livetext/write';
import { receive, type Ours } from '../sync/lost';
import { headless, type Headless } from './headless';
import { MarkdownCopy } from './markdownCopy';
import { dice } from './undoRuns';

const p = (text = '') => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] });
const [ONE, TWO] = ['abcdef', '123456'];

/** Two people in a note, whose letters take `lag` keys to reach the other, and what each is told lost its place. */
function two(lag: number) {
	const [a, b] = [1, 2].map((id) => {
		const doc = new Y.Doc();
		doc.clientID = id;
		return headless(doc);
	});
	let now = 0;
	const told = new Map([a, b].map((h) => [h, '']));
	const way: { at: number; to: Headless; u: Uint8Array }[] = [];
	const ours = new Map<Headless, Ours>();
	for (const [from, to] of [
		[a, b],
		[b, a]
	]) {
		const clients = new Set([from.doc.clientID]);
		const send = (u: Uint8Array) => {
			for (const { id } of Y.decodeUpdate(u).structs) clients.add(id.client);
			way.push({ at: now + lag, to, u });
		};
		ours.set(from, { is: (client) => clients.has(client), send });
		from.doc.on('update', (u: Uint8Array, origin: unknown) => void (origin !== 'heard' && send(u)));
	}
	const pass = (keys: number) => {
		now += keys;
		while (way.length && way[0].at <= now) {
			const { to, u } = way.shift()!;
			for (const { text } of receive(to.doc, u, 'heard', ours.get(to)))
				told.set(to, told.get(to) + text);
		}
	};
	return { a, b, pass, told };
}
const xml = (h: Headless) => h.doc.getXmlFragment('default').toString();
/** What of a text is one person's. */
const of = (text: string, all: string) => [...text].filter((c) => all.includes(c)).join('');

const LINES: Record<string, (h: Headless) => unknown> = {
	'a new line': (h) => h.press('Enter'),
	'a table cell': (h) => h.editor.commands.insertTable({ rows: 2, cols: 2 }),
	'a new list item': (h) => {
		h.editor.commands.toggleBulletList();
		h.press('Enter');
	},
	// It has its text still, which the two share.
	'a line emptied': (h) => h.press('Backspace')
};
/** Each letter once, however often it is there. */
const each = (letters: string) => [...new Set(letters)].sort().join('');

describe('two people begin to write in the same line', () => {
	for (const [name, make] of Object.entries(LINES))
		it(name, () => {
			for (const lag of [0, 1, 2, 3, 5, 100])
				for (const then of ['nothing', 'Enter elsewhere', 'undo and redo']) {
					const { a, b, pass, told } = two(lag);
					// With no lag the second to begin has the first one's text.
					const twice = lag > 0 && name !== 'a line emptied';
					const all = (h: Headless, who: string) => {
						const got = of(h.text(), who);
						// Undone before the copy was here, what was in it is in Recovered text.
						return twice ? each(got + of(told.get(h)!, who)) : got;
					};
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
						if (!twice) expect(all(a, ONE), `lag ${lag}`).toBe('');
						expect(all(b, TWO), `lag ${lag}`).toBe(TWO);
						a.press('Mod-y');
						pass(1000);
					}
					const what = `lag ${lag}, then ${then}`;
					expect(a.text(), what).toBe(b.text());
					expect(all(a, ONE), what).toBe(ONE);
					expect(all(b, TWO), what).toBe(TWO);
					expect(a.text().replace(/[a-f1-6X\n]/g, ''), what).toBe('Top');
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

const ATOMS = [
	['a line break', { type: 'hardBreak' }],
	['a picture', { type: 'image', attrs: { src: '/x.png' } }]
] as const;

describe.each(ATOMS)('as one puts %s in a line', (_, content) => {
	/** Empty lines, by who made them. Each is the second line of the note. */
	const EMPTY: Record<string, (h: Headless) => void> = {
		'Enter made': (h) => {
			h.editor.commands.setTextSelection(4);
			h.press('Enter');
		},
		'the Markdown view made': (h) => {
			const copy = new MarkdownCopy(h.doc, h.editor.schema);
			copy.write(h.editor.markdown!.parse('Top\n\n&nbsp;'));
			copy.destroy();
		},
		'a restore from history made': (h) =>
			h.doc.transact(() =>
				writeText(
					h.doc.getXmlFragment('default'),
					h.editor.schema.nodeFromJSON({ type: 'doc', content: [p('Top'), p()] })
				)
			)
	};
	it.each(Object.entries(EMPTY))('all that another types in it is kept: %s it', (_, make) => {
		for (const lag of [1, 2, 3, 5, 100])
			for (const id of [0, 1]) {
				const { a, b, pass } = two(lag);
				const [types, puts] = id ? [a, b] : [b, a];
				a.editor.commands.setContent({ type: 'doc', content: [p('Top')] });
				make(a);
				pass(1000);
				expect(a.editor.state.doc.childCount).toBe(2);
				for (const h of [a, b]) h.editor.commands.setTextSelection(6);
				for (let i = 0; i < TWO.length; i++) {
					types.type(TWO[i]);
					if (i === 1) puts.editor.commands.insertContent(content);
					pass(1);
				}
				pass(1000);
				expect(b.text(), `lag ${lag}`).toBe(a.text());
				// All of it, though what comes after can be put before.
				const typed = of(a.text(), TWO);
				expect([...typed].sort().join(''), `lag ${lag}`).toBe(TWO);
				expect(a.text(), `lag ${lag}`).toContain('*');
			}
	});

	it('all that another types in it is kept: someone emptied it', () => {
		const { a, b, pass, told } = two(100);
		a.editor.commands.setContent({ type: 'doc', content: [p('Top'), p('x')] });
		a.editor.view.dispatch(a.editor.state.tr.delete(6, 7));
		pass(1000);
		for (const h of [a, b]) h.editor.commands.setTextSelection(6);
		a.editor.commands.insertContent(content);
		b.type(TWO);
		pass(1000);
		expect(of(a.text(), TWO)).toBe(TWO);
		expect(b.text()).toBe(a.text());
		expect(told.get(b)).toBe('');
	});
	it('what another types in words that the Markdown view takes out beside it is kept', () => {
		const { a, b, pass } = two(100);
		for (const text of [`Milk{} eggs`, `{}Milk`, `Milk{}`]) {
			const line = text
				.split('{}')
				.flatMap((t, i) => [
					...(i ? [content, { type: 'text', text: 'Tea' }, content] : []),
					...(t ? [{ type: 'text', text: t }] : [])
				]);
			a.editor.commands.setContent({
				type: 'doc',
				content: [{ type: 'paragraph', content: line }]
			});
			pass(1000);
			const at = b.text().indexOf('Tea') + 2;
			b.editor.commands.setTextSelection(at);
			b.type(TWO);
			const copy = new MarkdownCopy(a.doc, a.editor.schema);
			const md = a.editor.getMarkdown();
			expect(md).toContain('Tea');
			copy.write(a.editor.markdown!.parse(md.replace('Tea', '')));
			pass(1000);
			pass(1000);
			expect(of(a.text(), TWO)).toBe(TWO);
			expect(b.text()).toBe(a.text());
		}
	});

	it.each([
		['above it', 2],
		['in it', 7],
		['below it', 10]
	])('that another empties, all keys go on working: Enter %s', (_, at) => {
		const { a, b, pass } = two(100);
		a.editor.commands.setContent({ type: 'doc', content: [p('Top'), p('Harbor'), p('End')] });
		pass(1000);
		a.editor.commands.setTextSelection({ from: 6, to: 12 });
		a.undo.stopCapturing();
		a.editor.commands.deleteSelection();
		b.editor.commands.setTextSelection(12);
		b.editor.commands.insertContent(content);
		pass(1000);
		expect(b.text()).toBe('Top\n*\nEnd');
		// Undone, the words that were taken out are beside what was put in, and done again gone.
		for (const [key, says] of [
			['Mod-z', 'Top\nHarbor*\nEnd'],
			['Mod-y', 'Top\n*\nEnd']
		]) {
			a.press(key);
			pass(1000);
			expect(a.text()).toBe(says);
			expect(b.text()).toBe(says);
		}
		for (const [h, letter] of [
			[a, 'y'],
			[b, 'z']
		] as const) {
			h.undo.stopCapturing();
			h.editor.commands.setTextSelection(at);
			h.press('Enter');
			h.type(letter);
			pass(1000);
			expect(h.text().split('\n')).toHaveLength(h === a ? 4 : 5);
			expect(b.text()).toBe(a.text());
			expect(xml(b)).toBe(xml(a));
		}
		expect(a.text().replace(/\n/g, '')).toMatch(/^T.*o.*p.*\*.*E.*n.*d/);
		expect(of(a.text(), 'yz')).toHaveLength(2);
	});
});

describe('the editor and the live document', () => {
	afterEach(() => void vi.restoreAllMocks());
	it('put what comes from elsewhere where it is, with a table in the note whose rows are not even', () => {
		const { a, b, pass } = two(0);
		const cell = (text: string) => ({ type: 'tableCell', content: [p(text)] });
		const rows = [[cell('one'), cell('two')], [cell('three')]];
		const table = {
			type: 'table',
			content: rows.map((content) => ({ type: 'tableRow', content }))
		};
		const note = { type: 'doc', content: [p('Harbor'), table, p('End')] };
		const frag = a.doc.getXmlFragment('default');
		// Two who add a row and a column at once leave one like it.
		a.doc.transact(() => writeText(frag, a.editor.schema.nodeFromJSON(note)), 'server');
		pass(1);
		const text = (frag.get(0) as Y.XmlElement).get(0) as Y.XmlText;
		a.doc.transact(() => text.insert(6, ' at low tide'), 'server');
		pass(1);
		for (const h of [a, b]) expect(h.text()).toMatch(/^Harbor at low tide\none\n/);
		b.editor.commands.setTextSelection(1);
		b.type('x');
		pass(1);
		expect(a.text()).toMatch(/^xHarbor at low tide\none\ntwo\nthree\n\nEnd$/);
		expect(b.editor.getJSON()).toEqual(a.editor.getJSON());
	});

	it('agree though a note on where letters went is damaged', () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const letter = { client: 1, clock: 5 };
		const to = { ...letter, type: null };
		for (const damaged of [
			null,
			'x',
			{ seen: [] },
			{ seen: [], transfers: [null] },
			{ seen: [], transfers: [{ target: to }] },
			{ seen: [null], transfers: [{ source: { ...letter, length: 1 }, target: to }] },
			{ seen: [[1, 9]], transfers: [{ source: { ...letter, length: 1e12 }, target: to }] }
		]) {
			const { a, b, pass } = two(0);
			a.type('Low tide');
			pass(1);
			// Where movesOf in livetext/moves.ts has them.
			a.doc.getMap('__tiptap_position_migrations:root:default').set('7:0', damaged);
			pass(1);
			b.editor.commands.setTextSelection(4);
			b.press('Enter');
			pass(1);
			a.editor.commands.setTextSelection(1);
			a.type('x');
			pass(1);
			for (const h of [a, b]) expect(h.text(), JSON.stringify(damaged)).toBe('xLow\n tide');
			b.undo.undo();
			pass(1);
			for (const h of [a, b]) expect(h.text().replace(/\n/g, '')).toBe('xLow tide');
		}
	});

	it('agree on an empty note, where each begins a line of their own', () => {
		for (const lag of [0, 1, 3, 100]) {
			const { a, b, pass } = two(lag);
			for (const h of [a, b]) h.editor.commands.setTextSelection(1);
			for (let i = 0; i < ONE.length; i++) {
				a.type(ONE[i]);
				b.type(TWO[i]);
				pass(1);
			}
			pass(1000);
			expect(b.text(), `lag ${lag}`).toBe(a.text());
			expect(of(a.text(), ONE), `lag ${lag}`).toBe(ONE);
			expect(of(a.text(), TWO), `lag ${lag}`).toBe(TWO);
		}
	});

	it('agree when someone else empties a list that is all selected here', () => {
		const { a, b, pass } = two(0);
		a.editor.commands.toggleBulletList();
		a.type('rope');
		pass(1);
		b.editor.commands.setTextSelection({ from: 3, to: b.editor.state.doc.content.size - 1 });
		a.editor.commands.setTextSelection({ from: 3, to: 7 });
		a.editor.commands.deleteSelection();
		pass(1);
		expect(b.editor.getJSON()).toEqual(a.editor.getJSON());
		expect(b.editor.getJSON().content![0].type).toBe('bulletList');
	});

	it('keep a line for what is typed in one that the Markdown view takes out of a paragraph', () => {
		const line = (words: string[]) =>
			words.flatMap((text, i) => [...(i ? [{ type: 'hardBreak' }] : []), { type: 'text', text }]);
		const all = ['Milk', 'Tea', 'End'];
		for (const at of [0, 1, 2]) {
			const { a, b, pass } = two(100);
			const content = [{ type: 'paragraph', content: line(all) }];
			a.editor.commands.setContent({ type: 'doc', content });
			pass(1000);
			b.editor.commands.setTextSelection(b.text().indexOf(all[at]) + 1 + all[at].length);
			b.type(TWO);
			new MarkdownCopy(a.doc, a.editor.schema).write({
				type: 'doc',
				content: [{ type: 'paragraph', content: line(all.filter((_, i) => i !== at)) }]
			});
			pass(1000);
			pass(1000);
			expect(b.text()).toBe(a.text());
			expect(a.text()).toBe(all.map((x, i) => (i === at ? TWO : x)).join('*'));
		}
	});

	it.each([
		['this version', (h: Headless) => h.press('Mod-z')],
		['one from before it', (h: Headless) => libraryUndo(h.editor.state)]
	])(
		'lose no line to an Undo in %s while someone else writes, in a note with a history',
		(_, undo) => {
			const lines = ['aa ab ac', 'ba bb bc', 'ca cb', 'ea eb', 'fa fb fc'];
			const start = (h: Headless, n: number) => {
				const at: number[] = [];
				h.editor.state.doc.descendants((node, pos) => {
					if (node.isTextblock && node.childCount) at.push(pos + 1);
				});
				return at[n % at.length];
			};
			for (let seed = 1; seed <= 12; seed++) {
				const d = dice(seed);
				let state: Uint8Array | null = null;
				const open = (id: number) => {
					const doc = new Y.Doc();
					doc.clientID = id;
					if (state) Y.applyUpdate(doc, state);
					return headless(doc);
				};
				for (let session = 0; session < 8; session++) {
					const h = open(100 + session);
					if (state) {
						h.editor.commands.toggleHeading({ level: 2 });
						h.editor.commands.setTextSelection(start(h, d.upTo(5)));
						h.editor.commands.toggleHeading({ level: 2 });
						h.editor.commands.toggleBulletList();
					} else h.editor.commands.setContent({ type: 'doc', content: lines.map(p) });
					state = Y.encodeStateAsUpdate(h.doc);
					h.close();
				}
				const [a, b] = [open(1), open(2)];
				a.editor.commands.setTextSelection(start(a, d.upTo(5)) + 2);
				a.press('Enter');
				a.type('w ');
				a.editor.commands.setTextSelection(start(a, 1 + d.upTo(4)));
				a.type(' ');
				a.editor.commands.setTextSelection(a.editor.state.selection.from - 1);
				if (!a.press('Backspace')) a.editor.commands.joinBackward();
				b.editor.commands.setTextSelection(start(b, d.upTo(5)));
				b.editor.commands.toggleHeading({ level: 3 });
				b.undo.stopCapturing();
				undo(b);
				let told = '';
				// Each hears all of the other, and then what came of that.
				for (let i = 0; i < 4; i++) {
					const sent = [b, a].map((h) => Y.encodeStateAsUpdate(h.doc));
					for (const [n, h] of [a, b].entries()) {
						const is = (client: number) => client === h.doc.clientID;
						for (const { text } of receive(h.doc, sent[n], 'heard', { is, send: () => {} }))
							told += text;
					}
				}
				for (const h of [a, b])
					for (const line of lines)
						for (const word of line.split(' '))
							expect((h.text() + told).replace(/\s/g, ''), `seed ${seed}: ${word}`).toContain(word);
				a.close();
				b.close();
			}
		}
	);

	it('grow by little with an Undo, however much was ever deleted in the note', () => {
		const { a, b, pass } = two(0);
		a.type('Opening words of a note');
		for (let i = 0; i < 200; i++) {
			a.undo.stopCapturing();
			a.editor.commands.setTextSelection(9);
			a.press(i % 2 ? 'Backspace' : 'Enter');
			if (i % 2) a.editor.commands.joinBackward();
		}
		a.undo.stopCapturing();
		a.type('x');
		pass(1);
		const [was, before] = [a.text(), Y.encodeStateAsUpdate(a.doc).length];
		a.undo.stopCapturing();
		a.editor.commands.toggleHeading({ level: 2 });
		a.press('Mod-z');
		pass(1);
		expect(a.text()).toBe(was);
		expect(b.text()).toBe(was);
		expect(Y.encodeStateAsUpdate(a.doc).length - before).toBeLessThan(3000);
	});

	it('give what is typed next a line of its own when somebody took the line away', () => {
		const { a, b, pass } = two(0);
		a.editor.commands.setContent({
			type: 'doc',
			content: [p('Opening words'), p('four'), p('End')]
		});
		pass(1);
		b.editor.commands.setTextSelection(20);
		b.type(' five');
		pass(1);
		a.editor.view.dispatch(a.editor.state.tr.delete(15, 26));
		pass(1);
		expect(b.text()).toBe('Opening words\nEnd');
		b.type('5 six');
		pass(1);
		expect(b.text()).toBe('Opening words\n5 six\nEnd');
		expect(a.text()).toBe(b.text());
	});

	it('leave the cursor in the line it is in when that becomes another, or it was put elsewhere', () => {
		const { a, b, pass } = two(0);
		a.editor.commands.setContent({
			type: 'doc',
			content: [p('Opening words'), p('four'), p('End')]
		});
		pass(1);
		b.editor.commands.setTextSelection(20);
		a.editor.commands.setTextSelection(17);
		a.editor.commands.toggleHeading({ level: 2 });
		pass(1);
		b.type('teen');
		pass(1);
		expect(b.text()).toBe('Opening words\nfourteen\nEnd');
		a.editor.view.dispatch(a.editor.state.tr.delete(15, 25));
		pass(1);
		b.editor.commands.setTextSelection(1);
		b.type('My ');
		pass(1);
		expect(b.text()).toBe('My Opening words\nEnd');
		expect(a.text()).toBe(b.text());
	});
});
