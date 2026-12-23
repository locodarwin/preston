// The editor without a page: typing, undo and changes to the sections, with
// two people whose edits have to come together.
import { TextSelection } from '@tiptap/pm/state';
import { describe, expect, it, vi } from 'vitest';
import { deleteAcross } from './across';
import { Manuscript } from './manuscript';
import { alone } from './harness/alone';
import { deleting, keeping, together, undoing } from './harness/wander';
import { Hub } from './memory';
import { write, Writer } from './sample';
import { FRAGMENT, type LostText } from './source';
import { blocksOf } from './ytext';

const ANNA = { id: 'anna', name: 'Anna', color: 'blue' };
const BEN = { id: 'ben', name: 'Ben', color: 'red' };

/** A chapter of three scenes, and a chapter with no scenes. */
function book() {
	const hub = new Hub();
	const maker = hub.join({ id: 'x', name: '', color: 'gray' });
	const w = new Writer(maker);
	const one = w.add('chapter', null, 'One');
	const s1 = w.add('scene', one, '', ['First scene.', 'Its second line.']);
	const s2 = w.add('scene', one, '', ['Second scene.', 'More of it.', 'Its end.']);
	const s3 = w.add('scene', one, '', ['Third scene.']);
	const two = w.add('chapter', null, 'Two', ['No scenes here.', 'Only words.']);
	maker.leave();
	return { hub, one, s1, s2, s3, two };
}

async function open(hub: Hub, who = ANNA) {
	const source = hub.join(who);
	const ms = await Manuscript.open(source);
	const lost: LostText[] = [];
	ms.on('lost', (l) => lost.push(l));
	return { ms, source, lost };
}

const text = (ms: Manuscript, id: string) => {
	const at = ms.find(id);
	return at ? at.node.textBetween(0, at.node.content.size, '|') : null;
};
const texts = (ms: Manuscript) =>
	ms
		.rows()
		.map((r) => `${ms.find(r.id)!.node.textBetween(0, ms.find(r.id)!.node.content.size, '|')}`);

/** The place just after some words. */
function after(ms: Manuscript, words: string): number {
	let found = -1;
	ms.state.doc.descendants((n, pos) => {
		if (found >= 0) return false;
		const i = n.isText ? n.text!.indexOf(words) : -1;
		if (i >= 0) found = pos + i + words.length;
	});
	if (found < 0) throw new Error(`no "${words}"`);
	return found;
}
const put = (ms: Manuscript, pos: number, end = pos) =>
	ms.view.dispatch(ms.state.tr.setSelection(TextSelection.create(ms.state.doc, pos, end)));
/** Types as the keyboard does, a character at a time. */
function type(ms: Manuscript, words: string) {
	for (const c of words) {
		const { from, to } = ms.state.selection;
		if (!ms.typed(from, to, c)) ms.view.dispatch(ms.state.tr.insertText(c));
	}
}
function agree(...all: Manuscript[]) {
	for (const ms of all) expect(ms.disagreements()).toEqual([]);
	for (const ms of all.slice(1)) {
		expect(ms.rows().map((r) => r.id)).toEqual(all[0].rows().map((r) => r.id));
		expect(ms.state.doc.toJSON()).toEqual(all[0].state.doc.toJSON());
	}
}

describe('typing', () => {
	it('goes into its own section only', async () => {
		const { hub, s1, s2 } = book();
		const { ms, source } = await open(hub);
		let others = 0;
		source.doc(s1)!.on('update', () => others++);
		put(ms, after(ms, 'Second scene'));
		type(ms, ' starts');
		expect(text(ms, s2)).toBe('Second scene starts.|More of it.|Its end.');
		expect(others).toBe(0);
		agree(ms);
	});

	it('is counted, up to the book', async () => {
		const { hub, one, s2 } = book();
		const { ms } = await open(hub);
		ms.countAll();
		expect(ms.counts.book.words).toBe(19);
		put(ms, after(ms, 'Second scene'));
		type(ms, ' starts right here');
		expect(ms.counts.of(s2).words).toBe(10);
		expect(ms.counts.of(one).words).toBe(17);
		expect(ms.counts.book.words).toBe(22);
	});

	it('is refused when the book is read only', async () => {
		const { hub, s1 } = book();
		const { ms, source } = await open(hub);
		source.readOnly = true;
		put(ms, after(ms, 'First'));
		ms.view.dispatch(ms.state.tr.insertText('x'));
		expect(text(ms, s1)).toBe('First scene.|Its second line.');
		expect(ms.structure.split()).toBeNull();
	});

	it('cannot join two sections', async () => {
		const { hub } = book();
		const { ms } = await open(hub);
		const before = ms.state.doc;
		ms.view.dispatch(ms.state.tr.delete(after(ms, 'First'), after(ms, 'Second')));
		expect(ms.state.doc).toBe(before);
		ms.view.dispatch(deleteAcross(ms.state.tr, after(ms, 'First'), after(ms, 'Third')));
		expect(texts(ms)).toEqual(['First', '', ' scene.', 'No scenes here.|Only words.']);
		agree(ms);
		ms.undo();
		expect(ms.state.doc.eq(before)).toBe(true);
		ms.redo();
		expect(texts(ms)).toEqual(['First', '', ' scene.', 'No scenes here.|Only words.']);
		agree(ms);
	});
});

describe('smart typography', () => {
	it('makes quotes, dashes and ellipses, each undone alone', async () => {
		const { hub, s3 } = book();
		const { ms } = await open(hub);
		put(ms, after(ms, 'Third scene.'));
		type(ms, ' "It\'s late--very...');
		expect(text(ms, s3)).toBe('Third scene. “It’s late—very…');
		ms.undo();
		expect(text(ms, s3)).toBe('Third scene. “It’s late—very...');
		type(ms, ' x');
		ms.undo();
		expect(text(ms, s3)).toContain('Third scene.');
		agree(ms);
	});

	it('can be turned off', async () => {
		const { hub, s3 } = book();
		const { ms } = await open(hub);
		ms.typography = { quotes: false, dashes: true, ellipses: false };
		put(ms, after(ms, 'Third scene.'));
		type(ms, '"a"--...');
		expect(text(ms, s3)).toBe('Third scene."a"—...');
	});
});

describe('undo', () => {
	it('goes back over scenes in the order they were typed in', async () => {
		const { hub, s1, s3 } = book();
		const { ms } = await open(hub);
		put(ms, after(ms, 'First'));
		type(ms, 'A');
		put(ms, after(ms, 'Third'));
		type(ms, 'B');
		put(ms, after(ms, 'FirstA'));
		type(ms, 'C');
		ms.undo();
		expect([text(ms, s1)?.slice(0, 7), text(ms, s3)?.slice(0, 7)]).toEqual(['FirstA ', 'ThirdB ']);
		ms.undo();
		expect([text(ms, s1)?.slice(0, 7), text(ms, s3)?.slice(0, 7)]).toEqual(['FirstA ', 'Third s']);
		ms.undo();
		expect(text(ms, s1)?.slice(0, 7)).toBe('First s');
		expect(ms.canUndo()).toBe(false);
		ms.redo();
		ms.redo();
		ms.redo();
		expect([text(ms, s1)?.slice(0, 7), text(ms, s3)?.slice(0, 7)]).toEqual(['FirstAC', 'ThirdB ']);
		agree(ms);
	});

	it("leaves someone else's words alone", async () => {
		const { hub, s1 } = book();
		const a = await open(hub);
		const b = await open(hub, BEN);
		put(a.ms, after(a.ms, 'First'));
		type(a.ms, ' and mine');
		put(b.ms, after(b.ms, 'and'));
		type(b.ms, ' theirs');
		expect(text(a.ms, s1)).toBe('First and theirs mine scene.|Its second line.');
		a.ms.undo();
		expect(text(a.ms, s1)).toBe('First theirs scene.|Its second line.');
		agree(a.ms, b.ms);
	});
});

/** Everything undone and done again, as somebody does who looks for where it went wrong. */
function backAndForth(ms: Manuscript) {
	let steps = 0;
	while (ms.undo()) steps++;
	for (; steps; steps--) ms.redo();
}

describe('undo, and all of it done again', () => {
	it('keeps the word after one that was deleted', async () => {
		const { hub, s3 } = book();
		const { ms } = await open(hub);
		put(ms, after(ms, 'Third scene.'));
		ms.editor.commands.splitBlock();
		type(ms, 'Low water. ');
		ms.boundary();
		type(ms, 'Nobody came.');
		ms.boundary();
		const end = after(ms, 'Low water. ');
		ms.view.dispatch(ms.state.tr.delete(end - 'Low water. '.length, end));
		expect(text(ms, s3)).toBe('Third scene.|Nobody came.');
		for (let round = 0; round < 3; round++) {
			backAndForth(ms);
			expect(text(ms, s3)).toBe('Third scene.|Nobody came.');
		}
		agree(ms);
	});

	it("keeps the word a line was split before, beside someone else's", async () => {
		const { hub, s2 } = book();
		const a = await open(hub);
		const b = await open(hub, BEN);
		const add = (ms: Manuscript, before: string, words: string) =>
			ms.view.dispatch(ms.state.tr.insertText(words, after(ms, before)));
		const cut = (before: string) => {
			put(a.ms, after(a.ms, before));
			a.ms.editor.commands.splitBlock();
			a.ms.boundary();
		};
		add(b.ms, 'More', ' still');
		add(a.ms, ' still', ' here');
		cut(' here');
		add(a.ms, ' of', ' all');
		a.ms.boundary();
		cut(' of');
		const want = 'Second scene.|More still here| of| all it.|Its end.';
		expect(text(a.ms, s2)).toBe(want);
		backAndForth(a.ms);
		expect(text(a.ms, s2)).toBe(want);
		agree(a.ms, b.ms);
	});
});

describe('undo when someone else has deleted the words', () => {
	it('takes back the step before, wherever in the book that is', async () => {
		const { hub, s1, s3 } = book();
		const a = await open(hub);
		const b = await open(hub, BEN);
		put(a.ms, after(a.ms, 'First'));
		type(a.ms, 'A');
		put(a.ms, after(a.ms, 'Third'));
		type(a.ms, 'D');
		put(a.ms, after(a.ms, 'Its'));
		type(a.ms, 'B');
		const at = after(b.ms, 'ItsB');
		b.ms.view.dispatch(b.ms.state.tr.delete(at - 1, at));
		a.ms.undo();
		expect(text(a.ms, s3)).toBe('Third scene.');
		expect(text(a.ms, s1)).toBe('FirstA scene.|Its second line.');
		agree(a.ms, b.ms);
	});
});

describe('undo of a line cut in two, when someone else has deleted the first half', () => {
	it.each(['', ' more'])(
		'keeps the second half on both pages (theirs in it: "%s")',
		async (more) => {
			const { hub, s1, s2 } = book();
			const a = await open(hub);
			const b = await open(hub, BEN);
			put(a.ms, after(a.ms, 'First'));
			type(a.ms, 'A');
			put(a.ms, after(a.ms, 'More of '));
			a.ms.editor.commands.splitBlock();
			a.ms.boundary();
			if (more) b.ms.view.dispatch(b.ms.state.tr.insertText(more, after(b.ms, 'it.')));
			const end = after(b.ms, 'More of ');
			b.ms.view.dispatch(b.ms.state.tr.delete(end - 'More of '.length - 1, end + 1));
			const want = `Second scene.|it.${more}|Its end.`;
			expect(text(a.ms, s2)).toBe(want);
			// The step is passed over, and the one before is taken back by the same key.
			a.ms.undo();
			expect(text(a.ms, s2)).toBe(want);
			expect(text(a.ms, s1)).toBe('First scene.|Its second line.');
			agree(a.ms, b.ms);
			a.ms.redo();
			expect(text(a.ms, s1)).toBe('FirstA scene.|Its second line.');
			expect(text(a.ms, s2)).toBe(want);
			// And undo works on after it.
			put(a.ms, after(a.ms, 'it.'));
			type(a.ms, '!');
			a.ms.undo();
			expect(text(a.ms, s2)).toBe(want);
			agree(a.ms, b.ms);
		}
	);
});

describe('splitting and merging', () => {
	it('splits a scene at the cursor and takes it back in order with typing', async () => {
		const { hub, s2 } = book();
		const { ms } = await open(hub);
		const start = ms.state.doc;
		put(ms, after(ms, 'More'));
		type(ms, '!');
		const made = ms.structure.split()!;
		expect(text(ms, s2)).toBe('Second scene.|More!');
		expect(text(ms, made)).toBe(' of it.|Its end.');
		expect(ms.here).toBe(made);
		type(ms, 'Then');
		expect(text(ms, made)).toBe('Then of it.|Its end.');
		agree(ms);
		ms.undo();
		expect(text(ms, made)).toBe(' of it.|Its end.');
		ms.undo();
		expect(text(ms, s2)).toBe('Second scene.|More! of it.|Its end.');
		expect(ms.find(made)).toBeNull();
		ms.undo();
		expect(ms.state.doc.eq(start)).toBe(true);
		expect(ms.canUndo()).toBe(false);
		ms.redo();
		ms.redo();
		ms.redo();
		expect(text(ms, s2)).toBe('Second scene.|More!');
		expect(text(ms, made)).toBe('Then of it.|Its end.');
		expect(ms.canRedo()).toBe(false);
		agree(ms);
	});

	it('leaves one scene break where *** was just typed, and puts it back when taken back', async () => {
		const { hub, s2 } = book();
		const a = await open(hub);
		const b = await open(hub, BEN);
		const blocks = (id: string) => {
			const { node } = a.ms.find(id)!;
			return Array.from({ length: node.childCount }, (_, i) => {
				const { type, textContent } = node.child(i);
				return type.name === 'paragraph' ? textContent : type.name;
			});
		};
		// What typing *** on a line of its own leaves: a break, and the cursor on a line after it.
		put(a.ms, after(a.ms, 'More of it.'));
		a.ms.editor.commands.splitBlock();
		a.ms.editor.commands.setHorizontalRule();
		a.ms.boundary();
		const whole = blocks(s2);
		expect(whole).toEqual(expect.arrayContaining(['More of it.', 'horizontalRule', 'Its end.']));
		const made = a.ms.structure.split()!;
		expect(blocks(s2)).toEqual(['Second scene.', 'More of it.']);
		expect(blocks(made).filter(Boolean)).toEqual(['Its end.']);
		expect(a.ms.rows().find((r) => r.id === made)!.separator).toBe(true);
		agree(a.ms, b.ms);
		a.ms.undo();
		expect(blocks(s2)).toEqual(whole);
		a.ms.redo();
		expect(blocks(s2)).toEqual(['Second scene.', 'More of it.']);
		// Written in since, it comes back whole, with the break in its place.
		put(b.ms, after(b.ms, 'Its end.'));
		type(b.ms, ' Truly.');
		a.ms.undo();
		expect(blocks(s2).filter(Boolean)).toEqual([
			'Second scene.',
			'More of it.',
			'horizontalRule',
			'Its end. Truly.'
		]);
		agree(a.ms, b.ms);
	});

	it('puts the break back where only the first part was written in since', async () => {
		const { hub, s3 } = book();
		const a = await open(hub);
		const b = await open(hub, BEN);
		put(a.ms, after(a.ms, 'Third scene.'));
		a.ms.editor.commands.splitBlock();
		a.ms.editor.commands.setHorizontalRule();
		a.ms.structure.split();
		put(b.ms, after(b.ms, 'Third scene.'));
		type(b.ms, ' More.');
		a.ms.undo();
		const { node } = a.ms.find(s3)!;
		expect(node.childCount).toBe(3);
		expect(node.child(0).textContent).toBe('Third scene. More.');
		expect(node.child(1).type.name).toBe('horizontalRule');
		expect(node.child(2).content.size).toBe(0);
		agree(a.ms, b.ms);
	});

	it('takes a line of asterisks for a break, and nothing with words in it', async () => {
		const { hub, s3 } = book();
		const { ms } = await open(hub);
		put(ms, after(ms, 'Third scene.'));
		ms.editor.commands.splitBlock();
		type(ms, '***');
		const made = ms.structure.split()!;
		expect(text(ms, s3)).toBe('Third scene.');
		expect(text(ms, made)).toBe('');
		ms.undo();
		expect(text(ms, s3)).toBe('Third scene.|***');
		type(ms, ' note');
		ms.structure.split();
		expect(text(ms, s3)).toBe('Third scene.|*** note');
		agree(ms);
	});

	it('leaves no break at the top of the second part either', async () => {
		const { hub, s3 } = book();
		const { ms } = await open(hub);
		put(ms, after(ms, 'Third scene.'));
		ms.editor.commands.splitBlock();
		ms.editor.commands.setHorizontalRule();
		type(ms, 'The end.');
		put(ms, after(ms, 'Third scene.'));
		const made = ms.structure.split()!;
		expect(ms.find(s3)!.node.childCount).toBe(1);
		expect(ms.find(made)!.node.firstChild!.textContent).toBe('The end.');
		agree(ms);
	});

	it('keeps what someone wrote in the second part when a split is taken back', async () => {
		const { hub, s2 } = book();
		const a = await open(hub);
		const b = await open(hub, BEN);
		put(a.ms, after(a.ms, 'More'));
		const made = a.ms.structure.split()!;
		put(b.ms, after(b.ms, ' of it.') + 5);
		type(b.ms, ' very');
		expect(text(a.ms, made)).toBe(' of it.|Its very end.');
		a.ms.undo();
		expect(text(a.ms, s2)).toBe('Second scene.|More of it.|Its very end.');
		agree(a.ms, b.ms);
	});

	it('leaves the second part where it is when the first is in the trash as the split is undone', async () => {
		const { hub, s2 } = book();
		const a = await open(hub);
		const b = await open(hub, BEN);
		put(a.ms, after(a.ms, 'More of it.'));
		const made = a.ms.structure.split()!;
		b.ms.structure.trash(s2);
		a.ms.undo();
		expect(a.ms.find(s2)).toBeNull();
		expect(text(a.ms, made)).toBe('Its end.');
		// Nothing was taken back, so there is nothing to do again once it is there.
		b.source.restore(s2);
		a.ms.redo();
		expect(text(a.ms, s2)).toBe('Second scene.|More of it.');
		expect(text(a.ms, made)).toBe('Its end.');
		agree(a.ms, b.ms);
	});

	it("makes the rest of a chapter's own words its first scene", async () => {
		const { hub, two } = book();
		const { ms, source } = await open(hub);
		put(ms, after(ms, 'here.'));
		const made = ms.structure.split()!;
		expect(source.sections().find((s) => s.id === made)).toMatchObject({
			parentId: two,
			kind: 'scene'
		});
		expect([text(ms, two), text(ms, made)]).toEqual(['No scenes here.', 'Only words.']);
		expect(ms.structure.mergesInto(made)).toBe(two);
		ms.structure.mergeBack(made);
		expect(text(ms, two)).toBe('No scenes here.|Only words.');
		agree(ms);
	});

	it('merges with the one before, and parts them again with later edits in place', async () => {
		const { hub, s1, s2 } = book();
		const a = await open(hub);
		const b = await open(hub, BEN);
		const start = a.ms.state.doc;
		expect(a.ms.structure.mergeBack(s2)).toBe(true);
		expect(text(a.ms, s1)).toBe('First scene.|Its second line.|Second scene.|More of it.|Its end.');
		a.ms.undo();
		expect(a.ms.state.doc.eq(start)).toBe(true);
		a.ms.redo();
		expect(a.ms.find(s2)).toBeNull();
		put(b.ms, after(b.ms, 'More'));
		type(b.ms, ' and more');
		put(b.ms, after(b.ms, 'First'));
		type(b.ms, ' ever');
		a.ms.undo();
		expect(text(a.ms, s1)).toBe('First ever scene.|Its second line.');
		expect(text(a.ms, s2)).toBe('Second scene.|More and more of it.|Its end.');
		agree(a.ms, b.ms);
	});

	it('will not merge a chapter of scenes with one of words', async () => {
		const { hub, one, two, s1 } = book();
		const { ms } = await open(hub);
		expect(ms.structure.mergesInto(two)).toBeNull();
		expect(ms.structure.mergesInto(one)).toBeNull();
		expect(ms.structure.mergesInto(s1)).toBeNull();
	});

	it('says what a co-author had typed offline in the part that moved', async () => {
		const { hub, s2 } = book();
		const a = await open(hub);
		const b = await open(hub, BEN);
		b.source.online = false;
		put(b.ms, after(b.ms, ' of it.') + 5);
		type(b.ms, ' unsent');
		put(a.ms, after(a.ms, 'More'));
		const made = a.ms.structure.split()!;
		b.source.online = true;
		agree(a.ms, b.ms);
		expect(text(a.ms, made)).toBe(' of it.|Its end.');
		const want = { sectionId: s2, text: ' unsent', author: 'ben', why: 'text-removed' };
		expect(a.lost).toMatchObject([want]);
		// Ben's own window finds them too, under the same key.
		expect(b.lost.map((l) => [l.key, l.text])).toEqual([[a.lost[0].key, ' unsent']]);
	});
});

describe('changes to the sections, all undone and done again', () => {
	const image = (ms: Manuscript, src = '/api/v1/files/1') =>
		ms.state.schema.nodes.image.create({ src, alt: 'A harbor' });
	const thereAndBack = (ms: Manuscript) => {
		const end = texts(ms);
		while (ms.undo());
		const start = texts(ms);
		while (ms.redo());
		return { start, end, again: texts(ms) };
	};

	it.each(['toggleBold', 'setLink'] as const)(
		'keeps what was typed after a split with a picture in it that has marks (%s)',
		async (mark) => {
			const { hub } = book();
			const { ms } = await open(hub);
			const was = texts(ms);
			ms.view.dispatch(ms.state.tr.insert(after(ms, 'First'), image(ms)));
			ms.boundary();
			put(ms, after(ms, 'First') - 5, after(ms, ' scene.'));
			if (mark === 'toggleBold') ms.editor.commands.toggleBold();
			else ms.editor.commands.setLink({ href: 'https://example.org' });
			ms.boundary();
			put(ms, after(ms, ' sc'));
			ms.structure.split();
			type(ms, 'Then ');
			const { start, end, again } = thereAndBack(ms);
			expect(start).toEqual(was);
			expect(end.join()).toContain('Then ene.');
			expect(again).toEqual(end);
			agree(ms);
		}
	);

	it('keeps what was typed after a merge with a picture in it that has marks', async () => {
		const { hub, s1, s2 } = book();
		const { ms } = await open(hub);
		ms.view.dispatch(ms.state.tr.insert(after(ms, 'Second'), image(ms)));
		ms.boundary();
		put(ms, after(ms, 'Second') - 6, after(ms, ' scene.'));
		ms.editor.commands.toggleBold();
		ms.boundary();
		ms.structure.mergeBack(s2);
		put(ms, after(ms, 'Its second line.'));
		type(ms, ' Then.');
		const { end, again } = thereAndBack(ms);
		expect(text(ms, s1)).toContain('Its second line. Then.|Second');
		expect(again).toEqual(end);
		agree(ms);
	});

	it('puts a scene back beside one that was in the trash when it was moved', async () => {
		const { hub, s1, s2, s3, two } = book();
		const { ms } = await open(hub);
		const order = () => ms.source.sections().filter((s) => s.kind === 'scene');
		const was = order();
		ms.structure.mergeBack(s2);
		ms.structure.move(s1, { parentId: two, before: null, after: null });
		ms.undo();
		ms.undo();
		expect(order()).toEqual(was);
		expect(order().map((s) => s.id)).toEqual([s1, s2, s3]);
		ms.redo();
		ms.redo();
		expect(ms.source.sections().find((s) => s.id === s1)!.parentId).toBe(two);
	});

	it('puts the scenes of a chapter back in their places when it is parted again', async () => {
		const { hub, one, two, s1, s2, s3 } = book();
		const { ms } = await open(hub);
		// The second chapter has a scene of its own and no words, so that the two can be one.
		ms.replaceBlocks(two, [{ from: 0, to: 2, blocks: [] }]);
		ms.structure.move(s3, { parentId: two, before: null, after: null });
		const last = ms.source.sections().find((s) => s.id === s3)!;
		ms.structure.move(s2, { parentId: two, before: last.sortKey, after: null });
		const was = ms.source.sections();
		expect(ms.structure.mergeBack(two)).toBe(true);
		const inOne = ms.source.sections().filter((s) => s.parentId === one);
		expect(inOne.map((s) => s.id)).toEqual([s1, s3, s2]);
		ms.undo();
		expect(ms.source.sections()).toEqual(was);
	});

	it('takes back a split in a quotation in a list, leaving nothing behind', async () => {
		const { hub, s2 } = book();
		const { ms } = await open(hub);
		const { schema } = ms.state;
		const { orderedList, listItem, paragraph, blockquote } = schema.nodes;
		const line = (words: string) => paragraph.create(null, schema.text(words));
		ms.replaceBlocks(s2, [
			{
				from: 0,
				to: ms.find(s2)!.node.childCount,
				blocks: [
					orderedList.create(
						null,
						listItem.create(null, [line('Said:'), blockquote.create(null, line('Low tide.'))])
					)
				]
			}
		]);
		const was = ms.find(s2)!.node;
		put(ms, after(ms, 'Low'));
		const made = ms.structure.split()!;
		agree(ms);
		expect(text(ms, made)).toContain(' tide.');
		ms.undo();
		expect(ms.find(s2)!.node.eq(was)).toBe(true);
		// Written in since, the two parts are one line again, with no empty one between.
		ms.redo();
		put(ms, after(ms, ' tide.'));
		type(ms, '!');
		const b = await open(hub, BEN);
		put(b.ms, after(b.ms, 'Low'));
		type(b.ms, 'er');
		ms.undo();
		ms.undo();
		expect(text(ms, s2)).toBe('Said:|Lower tide.');
		agree(ms, b.ms);
	});

	it('does a split again in the same section when someone has written since', async () => {
		const { hub, s2 } = book();
		const a = await open(hub);
		const b = await open(hub, BEN);
		put(a.ms, after(a.ms, 'More'));
		const made = a.ms.structure.split()!;
		type(a.ms, 'Then');
		a.ms.undo();
		a.ms.undo();
		put(b.ms, after(b.ms, 'Its end.'));
		type(b.ms, ' Truly.');
		a.ms.redo();
		expect([text(a.ms, s2), text(a.ms, made)]).toEqual([
			'Second scene.|More',
			' of it.|Its end. Truly.'
		]);
		a.ms.redo();
		expect(text(a.ms, made)).toBe('Then of it.|Its end. Truly.');
		agree(a.ms, b.ms);
		while (a.ms.undo());
		expect(text(a.ms, s2)).toBe('Second scene.|More of it.|Its end. Truly.');
		agree(a.ms, b.ms);
	});

	it('merges again when someone has written since, and goes on to what was typed after', async () => {
		const { hub, s1, s2 } = book();
		const a = await open(hub);
		const b = await open(hub, BEN);
		a.ms.structure.mergeBack(s2);
		put(a.ms, after(a.ms, 'More'));
		type(a.ms, ', then,');
		a.ms.undo();
		a.ms.undo();
		put(b.ms, after(b.ms, 'Its end.'));
		type(b.ms, ' Truly.');
		a.ms.redo();
		expect(text(a.ms, s1)).toBe(
			'First scene.|Its second line.|Second scene.|More of it.|Its end. Truly.'
		);
		a.ms.redo();
		expect(text(a.ms, s1)).toContain('More, then, of it.');
		agree(a.ms, b.ms);
	});

	it('is the same at every step of a long history of everything', async () => {
		for (let seed = 1; seed <= 60; seed++) expect(await alone(seed), `history ${seed}`).toBeNull();
	});
});

describe('pictures in one line', () => {
	it('are each drawn as they are, when they come from the document', async () => {
		const { hub, s3 } = book();
		const a = await open(hub);
		const b = await open(hub, BEN);
		const { image } = a.ms.state.schema.nodes;
		const put = (src: string) => {
			const pos = after(a.ms, 'Third');
			a.ms.view.dispatch(a.ms.state.tr.insert(pos, image.create({ src })));
			a.ms.boundary();
		};
		const drawn = (ms: Manuscript) => {
			const out: string[] = [];
			ms.find(s3)!.node.descendants((n) => {
				if (n.type.name === 'image') out.push(`${n.attrs.src} ${n.attrs.width}`);
			});
			return out;
		};
		put('/api/v1/files/1');
		put('/api/v1/files/2');
		const want = ['/api/v1/files/2 null', '/api/v1/files/1 null'];
		expect(drawn(b.ms)).toEqual(want);
		while (a.ms.undo());
		while (a.ms.redo());
		expect(drawn(a.ms)).toEqual(want);
		// And one whose size alone was changed.
		a.ms.view.dispatch(a.ms.state.tr.setNodeAttribute(after(a.ms, 'Third'), 'width', 120));
		expect(drawn(b.ms)).toEqual(['/api/v1/files/2 120', '/api/v1/files/1 null']);
		agree(a.ms, b.ms);
	});
});

describe('the outline', () => {
	it('moves a scene with its cursor and not its words', async () => {
		const { hub, one, two, s1, s2, s3 } = book();
		const { ms, source } = await open(hub);
		let updates = 0;
		for (const id of [s1, s2, s3]) source.doc(id)!.on('update', () => updates++);
		put(ms, after(ms, 'First'));
		ms.structure.move(s1, { parentId: two, before: null, after: null });
		expect(ms.rows().map((r) => r.id)).toEqual([s2, s3, two, s1]);
		expect(ms.here).toBe(s1);
		expect(updates).toBe(0);
		ms.undo();
		expect(ms.rows().map((r) => r.id)).toEqual([s1, s2, s3, two]);
		ms.redo();
		expect(ms.rows().map((r) => r.id)).toEqual([s2, s3, two, s1]);
		expect(ms.structure.move(one, { parentId: s1, before: null, after: null })).toBe(false);
		agree(ms);
	});

	it('renames, makes and trashes, and takes each back', async () => {
		const { hub, one, s2, s3 } = book();
		const { ms } = await open(hub);
		ms.structure.rename(one, '  A new   name ');
		expect(ms.rows()[0].headings[0]).toMatchObject({ label: 'Chapter One', title: 'A new name' });
		const made = ms.structure.create(
			{ kind: 'scene' },
			{ parentId: one, before: ms.placed().find((p) => p.row.id === s3)!.row.sortKey, after: null }
		)!;
		type(ms, 'New.');
		ms.structure.trash(s2);
		expect(texts(ms)[2]).toBe('New.');
		ms.undo();
		expect(text(ms, s2)).toBe('Second scene.|More of it.|Its end.');
		ms.undo();
		ms.undo();
		expect(ms.find(made)).toBeNull();
		ms.undo();
		expect(ms.rows()[0].headings[0].title).toBe('One');
		for (let i = 0; i < 4; i++) ms.redo();
		expect(text(ms, made)).toBe('New.');
		expect(ms.find(s2)).toBeNull();
		agree(ms);
	});
});

describe('after it has closed', () => {
	it('takes what still comes from Find, a menu or a wait, and changes nothing', async () => {
		const { hub, s1, s2 } = book();
		const { ms, source } = await open(hub);
		ms.setLayer('find', { class: 'ms-match', ranges: () => [] });
		const was = text(ms, s1);
		ms.destroy();
		expect(ms.closed).toBe(true);
		ms.setLayer('find', null);
		ms.setLayer('find', { class: 'ms-match', ranges: () => [] });
		ms.refreshLayers();
		ms.setAppearance({ ...ms.appearance, dim: 'paragraph', numbers: 'roman' });
		expect(ms.goTo(s2)).toBe(false);
		ms.enter(s2);
		ms.reveal();
		await ms.bring(s2);
		await ms.whole();
		expect([ms.undo(), ms.redo()]).toEqual([false, false]);
		ms.destroy();
		const other = await open(hub, BEN);
		expect(text(other.ms, s1)).toBe(was);
		expect(source.readOnly).toBe(false);
	});
});

describe('a chapter of scenes', () => {
	it('shows the words someone else writes in it above its first scene', async () => {
		const { hub, one, s1 } = book();
		const a = await open(hub);
		const b = await open(hub, BEN);
		expect(a.ms.find(one)).toBeNull();
		b.source.doc(one)!.transact(() => write(b.source.doc(one)!, ['An opening.']));
		expect(texts(a.ms).slice(0, 2)).toEqual(['An opening.', 'First scene.|Its second line.']);
		agree(a.ms, b.ms);
		// Deleted again there, its line goes here too, and stays where the cursor is in it.
		put(b.ms, after(b.ms, 'opening.'));
		const at = b.ms.find(one)!;
		b.ms.view.dispatch(b.ms.state.tr.delete(at.pos + 2, at.pos + at.node.nodeSize - 2));
		expect(text(b.ms, one)).toBe('');
		expect(a.ms.find(one)).toBeNull();
		put(b.ms, after(b.ms, 'First'));
		expect(b.ms.find(one)).toBeNull();
		expect(b.ms.here).toBe(s1);
		agree(a.ms, b.ms);
	});

	it('in the trash leaves a scene someone moved into it meanwhile in the book', async () => {
		const { hub, one, two, s1 } = book();
		const a = await open(hub);
		const b = await open(hub, BEN);
		b.source.online = false;
		b.ms.structure.move(s1, { parentId: two, before: null, after: null });
		a.ms.structure.trash(two);
		b.source.online = true;
		agree(a.ms, b.ms);
		expect(text(a.ms, s1)).toBe('First scene.|Its second line.');
		expect(a.ms.find(two)).toBeNull();
		expect(b.lost).toEqual([]);
		a.ms.undo();
		agree(a.ms, b.ms);
		expect(a.ms.placed().find((p) => p.row.id === s1)!.parentId).toBe(two);
		expect(a.ms.find(one)).toBeNull();
	});
});

describe('someone else’s cursor', () => {
	const caret = (ms: Manuscript) => {
		const { $head } = ms.state.selection;
		return `${$head.parent.textContent.slice(0, $head.parentOffset)}|`;
	};

	it('stays by its words when a paragraph or a scene is cut in two, and that is undone', async () => {
		const { hub, s2 } = book();
		const a = await open(hub);
		const b = await open(hub, BEN);
		put(b.ms, after(b.ms, 'More of'));
		put(a.ms, after(a.ms, 'More of i'));
		a.ms.editor.commands.splitBlock();
		expect(text(b.ms, s2)).toBe('Second scene.|More of i|t.|Its end.');
		expect(caret(b.ms)).toBe('More of|');
		a.ms.undo();
		expect(caret(b.ms)).toBe('More of|');
		put(a.ms, after(a.ms, 'Second'));
		a.ms.editor.commands.splitBlock();
		a.ms.undo();
		put(a.ms, after(a.ms, 'Its'));
		a.ms.structure.split();
		expect(caret(b.ms)).toBe('More of|');
		a.ms.undo();
		expect(caret(b.ms)).toBe('More of|');
		expect(text(b.ms, s2)).toBe('Second scene.|More of it.|Its end.');
		type(b.ms, '!');
		agree(a.ms, b.ms);
		expect(text(a.ms, s2)).toBe('Second scene.|More of! it.|Its end.');
	});

	it('stays in its section when the line it is in goes, or an empty scene is written in', async () => {
		const { hub, one, s1, s2, s3 } = book();
		const a = await open(hub);
		const b = await open(hub, BEN);
		const here = () => b.ms.state.selection.$head.node(1).attrs.id;
		const remove = (words: string) => {
			const $at = a.ms.state.doc.resolve(after(a.ms, words));
			a.ms.view.dispatch(a.ms.state.tr.delete($at.before(), $at.after()));
		};
		// The last line of a scene, with the next scene right after it.
		put(b.ms, after(b.ms, 'Its end'));
		remove('Its end.');
		expect([here(), caret(b.ms)]).toEqual([s2, 'More of it.|']);
		// The first, with another scene before.
		put(b.ms, after(b.ms, 'Second'));
		remove('Second scene.');
		expect([here(), caret(b.ms)]).toEqual([s2, '|']);

		const key = (id: string) => a.source.sections().find((r) => r.id === id)!.sortKey;
		const empty = a.source.create(
			{ kind: 'scene' },
			{ parentId: one, before: key(s1), after: key(s2) }
		);
		await b.ms.bring(empty);
		b.ms.goTo(empty);
		expect(here()).toBe(empty);
		a.ms.goTo(empty);
		type(a.ms, 'The tide was out.');
		expect([here(), caret(b.ms)]).toEqual([empty, '|']);
		type(b.ms, 'At dawn. ');
		expect(text(a.ms, empty)).toBe('At dawn. The tide was out.');
		expect(text(a.ms, s2)).toBe('More of it.');
		expect(text(a.ms, s3)).toBe('Third scene.');
		agree(a.ms, b.ms);
	});
});

// More of the same, as many as one likes: harness/stress.spec.ts.
describe('two people, offline and on', () => {
	const seeds = [1, 2, 3, 5, 8, 7, 99, 31337, 5551, 20, 21, 22];
	// What each went wrong by once:
	/** An emptied chapter's line left on one page; two copies in another order after an undo. */
	const mended = [900182, 1100179, 2300299];
	/** Words written over others by the letters they shared, and then half lost. */
	const kept = [100231, 300136, 600022, 100089, 100367];

	it.each([...seeds, ...mended])(
		'end with the same book (seed %i)',
		async (seed) => {
			const run = await together(seed);
			expect(run.wrong).toBeNull();
			expect(run.words).toBeGreaterThan(50);
		},
		60_000
	);

	it.each([...seeds, ...kept])(
		'keep every word, on the page or among the lost (seed %i)',
		async (seed) => {
			const run = await keeping(seed);
			expect(run.wrong).toBeNull();
			expect(run.words).toBeGreaterThan(50);
		},
		60_000
	);

	it.each(seeds)(
		"take back what they wrote, and none of the other's (seed %i)",
		async (seed) => {
			const run = await undoing(seed);
			expect(run.wrong).toBeNull();
			expect(run.words).toBeGreaterThan(50);
		},
		60_000
	);
});

describe('two people, one of whom undoes while the other deletes', () => {
	// The first eight lost a word when undo took back a line cut in two.
	it.each([11, 24, 63, 115, 180, 391, 413, 475, 1, 2, 3, 4])(
		'lose no word that nobody deleted (seed %i)',
		async (seed) => {
			const run = await deleting(seed);
			expect(run.wrong).toBeNull();
			expect(run.words).toBeGreaterThan(30);
		},
		60_000
	);
});

describe('putting an earlier version back', () => {
	const line = (ms: Manuscript, words: string) =>
		ms.state.schema.nodes.paragraph.create(null, ms.state.schema.text(words));

	it('is one step of undo, among the typing before and after it', async () => {
		const { hub, s2 } = book();
		const { ms, source } = await open(hub);
		put(ms, after(ms, 'Its end'));
		type(ms, ' now');
		const typed = 'Second scene.|More of it.|Its end now.';
		expect(text(ms, s2)).toBe(typed);
		// What was typed is saved by itself first, and then what is put back.
		const saves: [string | undefined, string][] = [];
		vi.spyOn(source, 'save').mockImplementation((id) => {
			const lines = blocksOf(source.doc(s2)!.getXmlFragment(FRAGMENT)).map((b) => String(b.get(0)));
			saves.push([id, lines.join('|')]);
		});
		ms.replaceBlocks(s2, [
			{ from: 0, to: 1, blocks: [line(ms, 'An earlier start.')] },
			{ from: 2, to: 3, blocks: [line(ms, 'An earlier end.'), line(ms, 'And after.')] }
		]);
		const back = 'An earlier start.|More of it.|An earlier end.|And after.';
		expect(saves.slice(-2)).toEqual([
			[undefined, typed],
			[s2, back]
		]);
		expect(text(ms, s2)).toBe(back);
		agree(ms);
		put(ms, after(ms, 'And after.'));
		type(ms, 'More');
		ms.undo();
		expect(text(ms, s2)).toBe(back);
		ms.undo();
		expect(text(ms, s2)).toBe(typed);
		ms.redo();
		expect(text(ms, s2)).toBe(back);
		ms.undo();
		ms.undo();
		expect(text(ms, s2)).toBe('Second scene.|More of it.|Its end.');
		agree(ms);
	});

	it('is taken back and done again by itself, and never what was typed before or after it', async () => {
		const { hub, s1, s2 } = book();
		const a = await open(hub);
		const b = await open(hub, BEN);
		const { ms } = a;
		put(ms, after(ms, 'Its end'));
		type(ms, ' now');
		const typed = text(ms, s2);
		ms.replaceBlocks(s2, [{ from: 0, to: 1, blocks: [line(ms, 'Put back.')] }]);
		const step = ms.lastStep!;
		const back = text(ms, s2);
		expect(ms.take(step, 'redo')).toBe(false);
		expect(ms.take(step, 'undo')).toBe(true);
		expect(text(ms, s2)).toBe(typed);
		expect(ms.take(step, 'undo')).toBe(false);
		expect(text(ms, s2)).toBe(typed);
		// The same step still, however often.
		expect(ms.take(step, 'redo')).toBe(true);
		expect([text(ms, s2), ms.lastStep]).toEqual([back, step]);
		put(ms, after(ms, 'First'));
		type(ms, ' ever');
		expect(ms.take(step, 'undo')).toBe(false);
		expect(text(ms, s1)).toBe('First ever scene.|Its second line.');
		ms.undo();
		// With its scene in the trash it comes to nothing, and what is before it stays.
		put(ms, after(ms, 'First'));
		type(ms, ' of all');
		ms.replaceBlocks(s2, [{ from: 0, to: 1, blocks: [line(ms, 'Again.')] }]);
		b.ms.structure.trash(s2);
		expect(ms.take(ms.lastStep!, 'undo')).toBe(false);
		expect(text(ms, s1)).toBe('First of all scene.|Its second line.');
	});

	it('keeps what a co-author types meanwhile in a paragraph that is not replaced', async () => {
		const { hub, s2 } = book();
		const a = await open(hub);
		const b = await open(hub, BEN);
		b.source.online = false;
		put(b.ms, after(b.ms, 'More of it'));
		type(b.ms, ', says Ben');
		a.ms.replaceBlocks(s2, [
			{ from: 0, to: 1, blocks: [] },
			// Much like the one that stays, which is not to be written over with it.
			{ from: 2, to: 3, blocks: [line(a.ms, 'More of it.'), line(a.ms, 'More of it, and more.')] }
		]);
		b.source.online = true;
		expect(text(a.ms, s2)).toBe('More of it, says Ben.|More of it.|More of it, and more.');
		expect(b.lost).toEqual([]);
		agree(a.ms, b.ms);
		a.ms.undo();
		expect(text(a.ms, s2)).toBe('Second scene.|More of it, says Ben.|Its end.');
		agree(a.ms, b.ms);
	});

	it('fills an empty scene, empties one, and leaves a book that is read only alone', async () => {
		const { hub, s1, s3 } = book();
		const { ms, source } = await open(hub);
		ms.replaceBlocks(s3, [{ from: 0, to: 1, blocks: [] }]);
		expect(text(ms, s3)).toBe('');
		agree(ms);
		ms.undo();
		expect(text(ms, s3)).toBe('Third scene.');
		const made = ms.structure.create(
			{ kind: 'scene' },
			{ parentId: null, before: null, after: null }
		)!;
		ms.replaceBlocks(made, [{ from: 0, to: 0, blocks: [line(ms, 'Put back.')] }]);
		expect(text(ms, made)).toBe('Put back.');
		agree(ms);
		source.readOnly = true;
		expect(ms.replaceBlocks(s1, [{ from: 0, to: 1, blocks: [] }])).toBeNull();
		expect(text(ms, s1)).toBe('First scene.|Its second line.');
	});

	it("brings back a chapter's own words when it has only scenes now", async () => {
		const { hub, one } = book();
		const { ms } = await open(hub);
		expect(text(ms, one)).toBeNull();
		ms.replaceBlocks(one, [{ from: 0, to: 0, blocks: [line(ms, 'Before the scenes.')] }]);
		expect(text(ms, one)).toBe('Before the scenes.');
		agree(ms);
		ms.undo();
		expect(ms.textNode(one)?.textContent).toBe('');
	});
});
