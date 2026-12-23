// The plugin's record of what is marked, without an editor on a page. What
// the page does is in trial/.
import { Schema } from '@tiptap/pm/model';
import { EditorState, TextSelection, type Transaction } from '@tiptap/pm/state';
import { describe, expect, it } from 'vitest';
import { textOf } from './blocks.js';
import { misspellingAt, spellingKey, spellingPlugin } from './plugin.js';
import type { Spelling } from './service.js';

const schema = new Schema({
	nodes: {
		doc: { content: 'scene+' },
		scene: { content: 'block+' },
		paragraph: { group: 'block', content: 'inline*' },
		codeBlock: { group: 'block', content: 'text*', code: true },
		text: { group: 'inline' },
		hardBreak: { group: 'inline', inline: true },
		note: { group: 'inline', inline: true }
	},
	marks: { italic: {}, code: { code: true } }
});
const { nodes, marks } = schema;
const p = (...text: string[]) =>
	nodes.paragraph.create(
		null,
		text.filter(Boolean).map((one) => schema.text(one))
	);

const WRONG = new Set(['teh', 'wrod', 'shadwo', 'shadwos']);

/** A service that has every answer at once. */
const service = {
	version: 0,
	status: 'ready',
	known: (key: string) => (WRONG.has(key) ? 1 : 0),
	check: async () => true
} as unknown as Spelling;

async function start(...paragraphs: string[]) {
	const plugin = spellingPlugin({ service });
	const doc = nodes.doc.create(null, [
		nodes.scene.create(
			null,
			paragraphs.map((one) => p(one))
		)
	]);
	return checked(EditorState.create({ doc, plugins: [plugin] }));
}

/** Does what the page's idle time would: looks at everything and marks it. */
async function checked(state: EditorState): Promise<EditorState> {
	const { findings } = spellingKey.getState(state)!;
	const read: ReturnType<typeof findings.read>[] = [];
	state.doc.descendants((node) => {
		if (node.isTextblock && !findings.of(node)) read.push(findings.read(node));
	});
	await findings.find(read);
	// Known now, so putting the document in place of itself marks it.
	const all = { from: 0, to: state.doc.content.size };
	const { marks: present, held, ignored } = spellingKey.getState(state)!;
	const { Decoration } = await import('@tiptap/pm/view');
	const wanted: InstanceType<typeof Decoration>[] = [];
	state.doc.descendants((node, pos) => {
		for (const { from, to, key } of (node.isTextblock && findings.of(node)) || []) {
			const [a, b] = [pos + 1 + from, pos + 1 + to];
			if (held && a < held.to && b > held.from) continue;
			if (ignored.find(a, b).length > 0) continue;
			wanted.push(Decoration.inline(a, b, {}, { key }));
		}
	});
	return state.apply(
		state.tr.setMeta(spellingKey, {
			kind: 'checked',
			ranges: [all],
			marks: wanted,
			stale: present.find()
		})
	);
}

const marked = (state: EditorState) =>
	spellingKey
		.getState(state)!
		.marks.find()
		.sort((a, b) => a.from - b.from)
		.map(({ from, to }) => state.doc.textBetween(from, to));

const type = (state: EditorState, text: string) =>
	[...text].reduce((now, one) => now.apply(now.tr.insertText(one)), state);
const cursor = (state: EditorState, pos: number) =>
	state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos)));
const where = (state: EditorState, text: string) => {
	let at = -1;
	state.doc.descendants((node, pos) => {
		if (node.isText && node.text!.includes(text)) at = pos + node.text!.indexOf(text);
	});
	return at;
};

describe('spelling marks', () => {
	it('follow the text as it changes before them', async () => {
		const state = await start('see teh sea', 'a wrod here');
		expect(marked(state)).toEqual(['teh', 'wrod']);
		const typed = type(cursor(state, 2), 'Now ');
		expect(marked(typed)).toEqual(['teh', 'wrod']);
	});

	it('leave the word being typed alone until the cursor leaves it', async () => {
		let state = await checked(type(cursor(await start('see '), 6), 'teh'));
		expect(marked(state)).toEqual([]);
		expect(spellingKey.getState(state)!.held).not.toBeNull();
		state = await checked(cursor(state, 2));
		expect(marked(state)).toEqual(['teh']);
	});

	it('mark a word once a space follows it', async () => {
		const state = await checked(type(cursor(await start('see '), 6), 'teh '));
		expect(marked(state)).toEqual(['teh']);
	});

	it('go from a word that is being mended', async () => {
		let state = await start('see teh sea');
		state = type(cursor(state, where(state, 'teh') + 3), 'n');
		expect(marked(state)).toEqual([]);
	});

	it('stay when the document is put in place of itself, as live documents do', async () => {
		const long = Array.from({ length: 40 }, (_, i) => `paragraph ${i} of teh book, which goes on`);
		let state = await start(...long, 'a wrod here');
		expect(marked(state)).toHaveLength(41);
		const scene = state.doc.child(0);
		const content = scene.content.replaceChild(5, p('someone else wrote shadwo here'));
		state = state.apply(
			state.tr.replaceWith(0, state.doc.content.size, nodes.scene.create(null, content))
		);
		expect(marked(state)).toHaveLength(40);
		// Only the paragraph that is new is left to look at.
		const { dirty } = spellingKey.getState(state)!;
		expect(dirty.reduce((sum, { from, to }) => sum + to - from, 0)).toBeLessThan(60);
		expect(marked(await checked(state))).toHaveLength(41);
	});

	it('and ignored words keep their places through that, in a long book too', async () => {
		let state = await start(...Array.from({ length: 700 }, (_, i) => `line ${i} of teh book`));
		const at = where(state, 'line 650 ') + 'line 650 of '.length;
		const meta = { kind: 'ignore', range: { from: at, to: at + 3 } };
		state = state.apply(state.tr.setMeta(spellingKey, meta));
		const content = state.doc.child(0).content.replaceChild(5, p('someone wrote here'));
		state = state.apply(
			state.tr.replaceWith(0, state.doc.content.size, nodes.scene.create(null, content))
		);
		expect(marked(state)).toHaveLength(698);
		expect(marked(await checked(state))).toHaveLength(698);
	});

	it('come back at once with a paragraph that was removed', async () => {
		const state = await start('see teh sea', 'a wrod here', 'the end');
		const block = state.doc.child(0).child(1);
		const at = 1 + state.doc.child(0).child(0).nodeSize;
		const gone = state.apply(state.tr.delete(at, at + block.nodeSize));
		expect(marked(gone)).toEqual(['teh']);
		const back = gone.apply(gone.tr.insert(at, block));
		expect(marked(back)).toEqual(['teh', 'wrod']);
	});

	it('are not part of the document', async () => {
		const state = await start('see teh sea');
		expect(JSON.stringify(state.doc.toJSON())).not.toContain('misspelled');
		expect(state.doc.eq(EditorState.create({ doc: state.doc }).doc)).toBe(true);
	});

	it('do not return where a word was ignored, though they stay elsewhere', async () => {
		let state = await start('teh one and teh other');
		const wrong = misspellingAt(state, 3)!;
		expect(wrong).toMatchObject({ word: 'teh', key: 'teh' });
		const meta = { kind: 'ignore', range: { from: wrong.from, to: wrong.to } };
		state = state.apply(state.tr.setMeta(spellingKey, meta));
		expect(marked(state)).toEqual(['teh']);
		state = type(cursor(state, 2), 'So ');
		state = await checked(cursor(state, 2));
		expect(marked(state)).toEqual(['teh']);
		expect(misspellingAt(state, 6)).toBeNull();
	});

	it('are found from either edge of a word, and nowhere else', async () => {
		const state = await start('see teh sea');
		const at = where(state, 'teh');
		expect(misspellingAt(state, at)?.word).toBe('teh');
		expect(misspellingAt(state, at + 3)?.word).toBe('teh');
		expect(misspellingAt(state, at - 2)).toBeNull();
	});

	it('all go when checking is turned off, and typing brings none', async () => {
		let state = await start('see teh sea');
		state = state.apply(state.tr.setMeta(spellingKey, { kind: 'enable', enabled: false }));
		expect(marked(state)).toEqual([]);
		expect(marked(type(cursor(state, 2), 'teh '))).toEqual([]);
	});

	it('survive many edits at once', async () => {
		const state = await start(...Array.from({ length: 60 }, () => 'the shadwo and the shadwo'));
		const tr: Transaction = state.tr;
		const places: number[] = [];
		state.doc.descendants((node, pos) => {
			if (node.isText) places.push(pos + 4, pos + 19);
		});
		for (const pos of places.reverse()) tr.insertText('teh', pos, pos + 6);
		const after = await checked(state.apply(tr));
		expect(new Set(marked(after))).toEqual(new Set(['teh']));
		expect(marked(after)).toHaveLength(120);
	});
});

describe('textOf', () => {
	it('keeps every place, with no words from code', () => {
		const block = nodes.paragraph.create(null, [
			schema.text('run '),
			schema.text('wrod', [marks.code.create()]),
			nodes.hardBreak.create(),
			schema.text('it', [marks.italic.create()]),
			nodes.note.create()
		]);
		const text = textOf(block);
		expect(text).toBe('run \uFFFC\uFFFC\uFFFC\uFFFC\nit\uFFFC');
		expect(text).toHaveLength(block.content.size);
	});
});
