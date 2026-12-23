// One person who writes, formats, splits, merges, moves and undoes at random, and
// then takes all of it back and does it again. Every step has to come out as it
// was, forward and back: text or sections that do not leave the later steps
// nowhere to go, and those are dropped with the words in them.
import { Fragment, Slice } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';
import { deleteAcross } from '../across';
import type { Manuscript } from '../manuscript';
import { Hub } from '../memory';
import { random } from '../sample';
import { firstBook, openSide } from './wander';

/** The book as it stands: its sections in their order and what each says. */
function shape(ms: Manuscript): string {
	const out: unknown[] = [];
	ms.state.doc.forEach((n) => {
		const p = ms.placed().find((x) => x.row.id === n.attrs.id);
		// A line for a chapter's own words that are gone is only there for the cursor.
		if (!p?.holds || ms.hasText(n.attrs.id)) out.push(n.toJSON());
	});
	return JSON.stringify(
		[out, ms.source.sections().map((s) => [s.id, s.parentId])],
		// No document keeps the marks on a picture.
		(_key, v) => (v?.type === 'image' ? { ...v, marks: undefined } : v)
	);
}

/** Letters none of which has been typed before, so that one lost, doubled or moved shows. */
class Letters {
	#next = 0x4e00;
	take = () => String.fromCharCode(this.#next++, this.#next++, this.#next++);
}

function act(ms: Manuscript, r: () => number, letters: Letters) {
	const pick = <T>(from: readonly T[]): T => from[Math.floor(r() * from.length)];
	const lines: { pos: number; size: number }[] = [];
	ms.state.doc.descendants((n, pos) => {
		if (n.isTextblock) lines.push({ pos: pos + 1, size: n.content.size });
		return !n.isTextblock;
	});
	const place = () => {
		const line = pick(lines);
		return { from: line.pos + Math.floor(r() * (line.size + 1)), end: line.pos + line.size };
	};
	const { from, end } = place();
	const to = Math.min(end, from + Math.floor(r() * 8));
	const id = String(ms.state.doc.resolve(from).node(1).attrs.id);
	// Made anew each time: they are for the text as it is when they are asked for.
	const commands = () => ms.editor.commands;
	const { paragraph, image } = ms.state.schema.nodes;
	const select = (a: number, b = a) =>
		ms.view.dispatch(ms.state.tr.setSelection(TextSelection.create(ms.state.doc, a, b)));
	const what = r();
	if (what < 0.33) ms.view.dispatch(ms.state.tr.insertText(letters.take(), from));
	else if (what < 0.41) {
		select(from);
		commands().splitBlock();
	} else if (what < 0.5) {
		if (to > from) ms.view.dispatch(ms.state.tr.delete(from, to));
	} else if (what < 0.54) {
		select(from);
		commands().joinBackward();
	} else if (what < 0.6) {
		select(from, to);
		commands()[pick(['toggleBold', 'toggleItalic', 'toggleStrike'] as const)]();
	} else if (what < 0.62) {
		select(from, to);
		commands().setLink({ href: `https://example.org/${Math.floor(r() * 9)}` });
	} else if (what < 0.66) {
		select(from, to);
		commands()[pick(['toggleBulletList', 'toggleOrderedList', 'toggleBlockquote'] as const)]();
	} else if (what < 0.68) {
		select(from);
		if (!commands().sinkListItem('listItem')) commands().liftListItem('listItem');
	} else if (what < 0.7) {
		const src = `/api/v1/files/${letters.take().charCodeAt(0)}`;
		ms.view.dispatch(ms.state.tr.insert(from, image.create({ src })));
	} else if (what < 0.75) {
		const line = () => paragraph.create(null, ms.state.schema.text(letters.take()));
		const pasted = new Slice(Fragment.from([line(), line(), line()]), 1, 1);
		ms.view.dispatch(ms.state.tr.replace(from, to, pasted));
	} else if (what < 0.77) {
		const other = place().from;
		ms.view.dispatch(deleteAcross(ms.state.tr, Math.min(from, other), Math.max(from, other)));
	} else if (what < 0.8) {
		select(from);
		ms.structure.split();
	} else if (what < 0.83) ms.structure.mergeBack(id);
	else if (what < 0.86) {
		if (ms.placed().find((p) => p.row.id === id)!.row.kind !== 'scene') return;
		const chapter = pick(ms.placed().filter((p) => p.row.kind === 'chapter'));
		ms.structure.move(id, { parentId: chapter.row.id, before: null, after: null });
	} else if (what < 0.96) ms.undo();
	else ms.redo();
}

/** What was not as it was, or null. */
export async function alone(seed: number, steps = 80): Promise<string | null> {
	const hub = new Hub('en-US', random(seed ^ 0x5eed));
	firstBook(hub);
	const { ms } = await openSide(hub.join({ id: 'anna', name: 'Anna', color: 'blue' }), 'anna');
	const r = random(seed);
	const letters = new Letters();
	for (let i = 0; i < steps; i++) {
		if (r() < 0.7) ms.boundary();
		act(ms, r, letters);
	}
	while (ms.redo());
	const back = [shape(ms)];
	while (ms.undo()) back.push(shape(ms));
	back.reverse();
	const forth = [shape(ms)];
	while (ms.redo()) forth.push(shape(ms));
	const wrong = ms.disagreements().length
		? 'the page is not what its documents say'
		: forth.length !== back.length
			? `${back.length} steps back and ${forth.length} forward`
			: back.findIndex((b, i) => b !== forth[i]);
	ms.destroy();
	if (typeof wrong === 'string') return wrong;
	return wrong < 0 ? null : `step ${wrong} was ${back[wrong]} and is ${forth[wrong]}`;
}
