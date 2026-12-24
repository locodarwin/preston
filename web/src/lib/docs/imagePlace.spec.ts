// Where a picture goes that takes a while to upload, with the person and somebody else
// writing on meanwhile: where the cursor was when it was pasted. The random runs say
// their seed; IMAGE_SEEDS=2000 IMAGE_FROM=1 runs more of them by hand.
import { Slice, type Node as PMNode } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';
import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { headless, type Headless } from './headless';
import { act, dice, Letters } from './undoRuns';

/** The uploads begun and not done, in order. */
const { uploads } = vi.hoisted(() => ({
	uploads: [] as { names: string[]; end: (ok?: boolean) => void }[]
}));
vi.mock('../uploads', async (original) => ({
	...(await original<typeof import('../uploads')>()),
	offline: () => false,
	uploadImages: (_ws: string, _id: string, files: File[]) =>
		new Promise((resolve) => {
			const names = files.map((f) => f.name);
			uploads.push({
				names,
				end: (ok = true) => resolve(ok ? names.map((name) => ({ id: name, name })) : [])
			});
		}),
	fetchImage: (_ws: string, _id: string, address: string) =>
		new Promise((resolve, reject) => {
			uploads.push({
				names: [address],
				end: (ok = true) =>
					ok ? resolve({ id: 'far', name: 'far.png' }) : reject(new Error('No.'))
			});
		})
}));
const { ImageInput } = await import('./imageInput');

const FAR = 'https://example.org/far.png';
const input = () => [ImageInput.configure({ ws: 'w', noteId: 'n' })];
const settle = () => new Promise((r) => setTimeout(r));

/** Two people in one note, each hearing the other at once. */
function two(content: object[]) {
	uploads.length = 0;
	const [a, b] = [1, 2].map((id) => {
		const doc = new Y.Doc();
		doc.clientID = id;
		return headless(doc, input());
	});
	for (const [one, other] of [
		[a, b],
		[b, a]
	])
		one.doc.on('update', (u: Uint8Array, origin: unknown) => {
			if (origin !== 'heard') Y.applyUpdate(other.doc, u, 'heard');
		});
	a.editor.commands.setContent({ type: 'doc', content });
	a.undo.stopCapturing();
	return [a, b];
}
const p = (text: string) => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] });

function put(h: Headless, before: string, end = before) {
	const { doc, tr } = h.editor.state;
	let [from, to] = [0, 0];
	doc.descendants((node, pos) => {
		if (!node.isText) return;
		if (node.text!.includes(before)) from = pos + node.text!.indexOf(before);
		if (node.text!.includes(end)) to = pos + node.text!.indexOf(end);
	});
	h.editor.view.dispatch(tr.setSelection(TextSelection.create(doc, from, to)));
}
const files = (names: string[]) =>
	names.map((name) => new File(['x'], name, { type: 'image/png' }));
function paste(h: Headless, ...names: string[]) {
	const event = {
		clipboardData: { files: files(names), getData: () => '' },
		preventDefault: () => {}
	};
	expect(h.send('handlePaste', event, Slice.empty)).toBe(true);
}
function pasteAddress(h: Headless) {
	const getData = (type: string) => (type === 'text/plain' ? FAR : '');
	const event = { clipboardData: { files: [], getData }, preventDefault: () => {} };
	expect(h.send('handlePaste', event, Slice.empty)).toBe(true);
}
/** The lines of a note, a picture as its name in brackets. */
function lines(h: Headless): string[] {
	const out: string[] = [];
	h.editor.state.doc.descendants((node) => {
		if (!node.isTextblock) return;
		let line = '';
		node.forEach((c) => {
			line += c.isText ? c.text : c.type.name === 'image' ? `[${c.attrs.alt}]` : '';
		});
		out.push(line);
		return false;
	});
	return out;
}
const isPicture = (node: PMNode) => node.childCount === 1 && !!node.firstChild!.attrs.src;
/** Where the cursor is: the text of its line before it. */
const cursor = (h: Headless) => {
	const { $from } = h.editor.state.selection;
	return $from.parent.textBetween(0, $from.parentOffset, '', '*');
};
async function done(i = 0, ok = true) {
	uploads[i].end(ok);
	await settle();
}

describe('a pasted picture goes where the cursor was', () => {
	it('while the person types on after it', async () => {
		const [a] = two([p('hello world')]);
		put(a, 'world');
		paste(a, 'one.png');
		a.type('wide ');
		await done();
		expect(lines(a)).toEqual(['hello [one]', 'wide world']);
		expect(cursor(a)).toBe('wide ');
	});

	it('while somebody else types before it in the same line', async () => {
		const [a, b] = two([p('hello world')]);
		put(a, 'world');
		paste(a, 'one.png');
		put(b, 'hello');
		b.type('well, ');
		await done();
		for (const h of [a, b]) expect(lines(h)).toEqual(['well, hello [one]', 'world']);
	});

	it('while somebody else types after it in the same line', async () => {
		const [a, b] = two([p('hello world')]);
		put(a, 'world');
		paste(a, 'one.png');
		put(b, 'ld');
		b.type('XX');
		await done();
		expect(lines(a)).toEqual(['hello [one]', 'worXXld']);
	});

	it('while both type, before it and after it', async () => {
		const [a, b] = two([p('hello world')]);
		put(a, 'world');
		paste(a, 'one.png');
		a.type('wide ');
		put(b, 'lo');
		b.type('YY');
		put(a, 'hel');
		a.type('so ');
		put(b, 'ld');
		b.type('XX');
		await done();
		expect(lines(a)).toEqual(['so helYYlo [one]', 'wide worXXld']);
	});

	it('while somebody who was away comes back with changes before it and after it', async () => {
		const [a, b] = two([p('hello world'), p('and so on')]);
		put(a, 'world');
		paste(a, 'one.png');
		const heard: Uint8Array[] = [];
		const away = new Y.Doc();
		away.clientID = 3;
		Y.applyUpdate(away, Y.encodeStateAsUpdate(b.doc));
		const c = headless(away);
		away.on('update', (u: Uint8Array) => heard.push(u));
		put(c, 'hello');
		c.type('XX');
		put(c, 'ld');
		c.type('YY');
		put(c, 'so');
		c.type('ZZ');
		Y.applyUpdate(a.doc, Y.mergeUpdates(heard), 'heard');
		await done();
		expect(lines(a)).toEqual(['XXhello [one]', 'worYYld', 'and ZZso on']);
	});

	it('though the line has been made a heading, or a list, by somebody else', async () => {
		for (const make of ['toggleHeading', 'toggleBulletList'] as const) {
			const [a, b] = two([p('hello world')]);
			put(a, 'world');
			paste(a, 'one.png');
			put(b, 'ld');
			if (make === 'toggleHeading') b.editor.commands.toggleHeading({ level: 2 });
			else b.editor.commands.toggleBulletList();
			await done();
			expect(lines(a).slice(0, 2)).toEqual(['hello [one]', 'world']);
		}
	});

	it('though the person undoes something before it', async () => {
		const [a] = two([p('hello world')]);
		put(a, 'lo');
		a.type('XX');
		a.undo.stopCapturing();
		put(a, 'world');
		paste(a, 'one.png');
		a.press('Mod-z');
		await done();
		expect(lines(a)).toEqual(['hello [one]', 'world']);
	});

	it.each([
		['small ', 'shell', ['[one]', 'shell']],
		['wide ', 'world', ['[one]', 'world']],
		['a red ', 'apple', ['[one]', 'apple']],
		['so ', 'so-so', ['[one]', 'so-so']],
		['sas', 'shell', ['[one]', 'shell']]
	])('though the words before it, %j before %j, are undone', async (typed, next, all) => {
		for (const over of ['', 'the ']) {
			const [a] = two([p(over + next)]);
			put(a, next);
			a.type(typed);
			paste(a, 'one.png');
			a.press('Mod-z');
			await done();
			expect(lines(a)).toEqual([over + all[0], all[1]]);
		}
	});

	it('in a list, a table cell and an empty note, with somebody else typing there', async () => {
		const item = (text: string) => ({ type: 'listItem', content: [p(text)] });
		const cell = (text: string) => ({ type: 'tableCell', content: [p(text)] });
		for (const box of [
			{ type: 'bulletList', content: [item('first'), item('hello world')] },
			{
				type: 'table',
				content: [
					{ type: 'tableRow', content: [cell('first'), cell('hello world')] },
					{ type: 'tableRow', content: [cell('x'), cell('y')] }
				]
			}
		]) {
			const [a, b] = two([box, p('')]);
			put(a, 'world');
			paste(a, 'one.png');
			put(b, 'rst');
			b.type('XX');
			put(b, 'lo');
			b.type('YY');
			await done();
			expect(lines(a).slice(0, 3)).toEqual(['fiXXrst', 'helYYlo [one]', 'world']);
		}
		const [a, b] = two([p('')]);
		a.editor.commands.setTextSelection(1);
		paste(a, 'one.png');
		b.editor.commands.setTextSelection(1);
		b.type('hello');
		await done();
		expect(lines(a).join('|')).toMatch(/^(hello)?\[one\]\|(hello)?$/);
		expect(lines(a)).toEqual(lines(b));
	});
});

describe('a place hard to tell', () => {
	it('in an empty line, though the person makes the list another kind', async () => {
		const items = ['one', '', 'two'].map((x) => ({ type: 'listItem', content: [p(x)] }));
		const [a] = two([p('over'), { type: 'bulletList', content: items }]);
		put(a, 'two');
		a.editor.commands.setTextSelection(a.editor.state.selection.from - 4);
		paste(a, 'here.png');
		a.editor.commands.toggleOrderedList();
		await done();
		expect(lines(a).slice(0, 4)).toEqual(['over', 'one', '[here]', '']);
	});

	it('in a column the person deletes: the cell beside it', async () => {
		const cell = (text: string) => ({ type: 'tableCell', content: [p(text)] });
		for (const at of ['x', 'y']) {
			const rows = [
				[cell('one'), cell('two')],
				[cell('x'), cell('y')]
			];
			const content = rows.map((cells) => ({ type: 'tableRow', content: cells }));
			const [a] = two([p('over'), { type: 'table', content }, p('')]);
			put(a, at);
			paste(a, 'here.png');
			a.editor.commands.deleteColumn();
			await done();
			expect(lines(a).slice(1, 4)).toEqual(
				at === 'x' ? ['two', '[here]', 'y'] : ['one', 'x[here]', '']
			);
		}
	});

	it('between words said twice, when the person deletes the first or the second of them', async () => {
		for (const first of [true, false]) {
			const [a] = two([p('so abab on')]);
			a.editor.commands.setTextSelection(6);
			paste(a, 'here.png');
			a.editor.commands.deleteRange(first ? { from: 4, to: 6 } : { from: 6, to: 8 });
			await done();
			expect(lines(a)).toEqual(first ? ['so [here]', 'ab on'] : ['so ab[here]', ' on']);
		}
	});
});

describe('several pictures', () => {
	it.each([[[0, 1, 2]], [[2, 1, 0]], [[1, 2, 0]]])(
		'pasted one after another are in that order, whichever is done first (%s)',
		async (order) => {
			const [a, b] = two([p('hello world')]);
			put(a, 'world');
			for (const name of ['one', 'two', 'three']) paste(a, `${name}.png`);
			for (const i of order) {
				put(b, 'hello');
				b.type('x');
				await done(i);
			}
			expect(lines(a)).toEqual(['xxxhello [one]', '[two]', '[three]', 'world']);
			expect(cursor(a)).toBe('');
			a.type('Z');
			expect(lines(a).at(-1)).toBe('Zworld');
		}
	);

	it('pasted at once are in their order', async () => {
		const [a, b] = two([p('hello world')]);
		put(a, 'world');
		paste(a, 'one.png', 'two.png');
		put(b, 'hello');
		b.type('x');
		await done();
		expect(lines(a)).toEqual(['xhello [one]', '[two]', 'world']);
	});

	it('pasted at two places are each at its own', async () => {
		const [a, b] = two([p('hello world')]);
		put(a, 'world');
		paste(a, 'two.png');
		put(a, 'lo ');
		paste(a, 'one.png');
		put(b, 'ld');
		b.type('XX');
		await done(1);
		await done(0);
		expect(lines(a)).toEqual(['hel[one]', 'lo [two]', 'worXXld']);
	});
});

describe('what was picked, and what fails', () => {
	it('takes the place of the words picked, if they still are', async () => {
		const [a, b] = two([p('hello cruel world')]);
		put(a, 'cruel', 'world');
		paste(a, 'one.png');
		put(b, 'hello');
		b.type('XX');
		await done();
		expect(lines(a)).toEqual(['XXhello [one]', 'world']);
	});

	it('leaves the note alone when the upload fails', async () => {
		const [a, b] = two([p('hello cruel world')]);
		put(a, 'cruel', 'world');
		paste(a, 'one.png');
		put(b, 'hello');
		b.type('XX');
		await done(0, false);
		expect(lines(a)).toEqual(['XXhello cruel world']);
		// The next one is no worse for it.
		put(a, 'world');
		paste(a, 'two.png');
		await done(1);
		expect(lines(a)).toEqual(['XXhello cruel [two]', 'world']);
	});

	it('an address that can not be fetched is a link where it was pasted', async () => {
		for (const ok of [true, false]) {
			const [a, b] = two([p('hello world')]);
			put(a, 'world');
			pasteAddress(a);
			put(b, 'hello');
			b.type('XX');
			await done(0, ok);
			expect(lines(a)).toEqual(ok ? ['XXhello [far]', 'world'] : [`XXhello ${FAR}world`]);
		}
	});
});

/**
 * Pictures pasted among random edits by two people. Of the letters there when one was
 * pasted, those before it are never after it, and those after it never before.
 */
async function run(seed: number, steps: number) {
	const d = dice(seed);
	const letters = new Letters();
	const people = two([p(letters.words(6)), p(letters.words(6))]);
	const story: string[] = [];
	const waiting: { name: string; before: Set<string>; after: Set<string>; i: number }[] = [];
	const say = (what: string) =>
		new Error(`seed ${seed}, step ${story.length}: ${what}\n${story.slice(-15).join('\n')}`);
	const finish = async (n: number) => {
		const [one] = waiting.splice(n, 1);
		await done(one.i);
		const text = lines(people[0]).join('\n');
		story.push(`${one.name} is in: ${text.replaceAll('\n', '|')}`);
		const at = text.indexOf(`[${one.name}]`);
		if (at < 0) throw say(`${one.name} is nowhere`);
		const wrong = [...text.slice(0, at)].filter((c) => one.after.has(c));
		wrong.push(...[...text.slice(at)].filter((c) => one.before.has(c)));
		// Code holds no picture: it goes right under it, after those that did before.
		let code = false;
		people[0].editor.state.doc.descendants((node, pos, parent, i) => {
			if (node.type.name !== 'paragraph' || node.firstChild?.attrs.alt !== one.name) return;
			const over = Array.from({ length: i! }, (_, k) => parent!.child(k));
			const box = over.findLast((x) => !isPicture(x));
			code = box?.type.name === 'codeBlock';
			// So do those that were at the same place in it.
			for (const { before, after } of code ? waiting : [])
				for (const c of box!.textContent) if (!before.delete(c)) after.delete(c);
		});
		if (wrong.length && !code) throw say(`${one.name} is on the wrong side of ${wrong.join('')}`);
	};
	for (let i = 0; i < steps; i++) {
		const who = d.upTo(2);
		const h = people[who];
		if (who === 0 && d.chance(25)) {
			const { doc, tr } = h.editor.state;
			const all: number[] = [];
			doc.descendants((node, pos) => {
				if (node.isTextblock && node.type.name !== 'codeBlock')
					for (let k = 0; k <= node.content.size; k++) all.push(pos + 1 + k);
			});
			if (!all.length) continue;
			const at = d.pick(all);
			h.editor.view.dispatch(tr.setSelection(TextSelection.create(doc, at)));
			const name = `p${i}`;
			const side = (from: number, to: number) => new Set(Letters.in(doc.textBetween(from, to)));
			waiting.push({
				name,
				before: side(0, at),
				after: side(at, doc.content.size),
				i: uploads.length
			});
			paste(h, `${name}.png`);
			story.push(`pastes ${name} at ${at}`);
		} else if (waiting.length && d.chance(20)) await finish(d.upTo(waiting.length));
		else {
			h.undo.stopCapturing();
			story.push(`${who} ${act(h, d, letters)}`);
		}
	}
	while (waiting.length) await finish(d.upTo(waiting.length));
	for (const h of people) h.close();
}

it('among random edits by two people, no letter changes sides', async () => {
	const { IMAGE_SEEDS, IMAGE_FROM } = process.env;
	const first = Number(IMAGE_FROM ?? 1);
	const seeds = Array.from({ length: Number(IMAGE_SEEDS ?? 40) }, (_, i) => first + i);
	// Those that have failed once, each for a reason of its own.
	if (!IMAGE_SEEDS) seeds.push(41, 64, 523, 632, 1283, 1600, 4921);
	const failed: string[] = [];
	for (const seed of seeds) await run(seed, 40).catch((err: Error) => failed.push(err.message));
	expect(failed.join('\n\n'), `${failed.length} failed`).toBe('');
}, 3_600_000);
