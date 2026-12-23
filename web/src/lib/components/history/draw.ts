// Draws blocks of a note's text to read, without an editor: as they are, or
// with the words that changed marked. What is in a version may have come from
// an import, so nothing in it is loaded or can be followed from here: only
// this server's own pictures show, and a link is its words.
import type { Node as PNode, Schema } from '@tiptap/pm/model';
import { DOMSerializer, Fragment } from '@tiptap/pm/model';
import { keptAt } from '../../attachmentUrl';
import { showPicture } from '../../shownPicture.svelte';
import type { Change } from '../../wordDiff';
import { BREAK, childrenOf, type Row } from './compare';

const serializers = new WeakMap<Schema, DOMSerializer>();
function serializerOf(schema: Schema): DOMSerializer {
	const known = serializers.get(schema);
	if (known) return known;
	const made = new DOMSerializer(
		{
			...DOMSerializer.nodesFromSchema(schema),
			image: picture,
			drawingEmbed: (n) => ['p', { class: 'hist-thing' }, `Drawing: ${n.attrs.name || 'no name'}`]
		},
		{ ...DOMSerializer.marksFromSchema(schema), link: () => ['span', { class: 'hist-link' }, 0] }
	);
	serializers.set(schema, made);
	return made;
}

function picture(n: PNode): HTMLElement {
	const src = String(n.attrs.src ?? '');
	const alt = String(n.attrs.alt ?? '');
	// Not any address of this server: only one that a picture is kept at.
	if (!keptAt(src)) {
		const words = document.createElement('span');
		words.className = 'hist-thing';
		words.textContent = `Picture${alt ? `: ${alt}` : ''}`;
		return words;
	}
	const img = document.createElement('img');
	img.loading = 'lazy';
	img.alt = alt;
	drawn.push(showPicture(img, src));
	// Its words, if it is not here, go beside it.
	const box = document.createElement('span');
	box.append(img);
	return box;
}

/** What fills the pictures drawn since they were last taken. */
let drawn: ReturnType<typeof showPicture>[] = [];

/** Runs what draws, and gives with it how to let go of the pictures in it once it is not shown. */
export function withPictures<T>(draw: () => T): { nodes: T; letGo: () => void } {
	drawn = [];
	const nodes = draw();
	const all = drawn;
	drawn = [];
	return { nodes, letGo: () => all.forEach((p) => p.destroy()) };
}

const said = (words: string) => {
	const s = document.createElement('span');
	s.className = 'visually-hidden';
	s.textContent = words;
	return s;
};

function drawBlock(block: PNode): Node {
	return serializerOf(block.type.schema).serializeNode(block);
}

/** A block's element with nothing in it, and where what it holds goes. */
function shell(block: PNode): { dom: HTMLElement; inside: HTMLElement } {
	const spec = serializerOf(block.type.schema).nodes[block.type.name](block);
	const { dom, contentDOM } = DOMSerializer.renderSpec(document, spec);
	return { dom: dom as HTMLElement, inside: contentDOM ?? (dom as HTMLElement) };
}

/** Marks a whole block as added or removed. */
function marked(block: PNode, kind: 'added' | 'removed'): HTMLElement {
	const el = document.createElement(kind === 'added' ? 'ins' : 'del');
	el.className = 'hist-block';
	el.append(said(kind === 'added' ? 'Added: ' : 'Removed: '), drawBlock(block));
	return el;
}

/** The text of one or two paragraphs with its changes, in as many paragraphs as there are now. */
function drawWords(changes: Change[], was: readonly PNode[], is: readonly PNode[]): Node[] {
	const serializer = serializerOf(is[0].type.schema);
	const out: { dom: HTMLElement; inside: HTMLElement }[] = [shell(is[0])];
	/** Goes through some blocks a stretch of text at a time. */
	const reader = (blocks: readonly PNode[]) => {
		let block = 0;
		let at = 0;
		return (text: string): (Fragment | null)[] => {
			const parts = text.split(BREAK);
			return parts.flatMap((part, i) => {
				const cut = blocks[block]?.content.cut(at, at + part.length) ?? Fragment.empty;
				at += part.length;
				if (i === parts.length - 1) return [cut];
				block++;
				at = 0;
				return [cut, null];
			});
		};
	};
	const [old, now] = [reader(was), reader(is)];
	let here = 0;
	for (const c of changes) {
		const pieces = c.kind === 'removed' ? old(c.text) : now(c.text);
		// The same words are in both.
		if (c.kind === 'same') old(c.text);
		let box: HTMLElement | null = null;
		for (const p of pieces) {
			if (c.kind !== 'same' && !box) {
				box = document.createElement(c.kind === 'added' ? 'ins' : 'del');
				box.append(said(c.kind === 'added' ? 'Added: ' : 'Removed: '));
			}
			if (p) {
				if (p.size) (box ?? out.at(-1)!.inside).append(serializer.serializeFragment(p));
				continue;
			}
			// The end of a paragraph: the next one starts, unless it is one that is gone.
			if (box) {
				const mark = document.createElement('span');
				mark.className = 'hist-break';
				mark.textContent = '¶';
				mark.setAttribute('role', 'img');
				mark.setAttribute('aria-label', 'Paragraph break');
				box.append(mark);
				out.at(-1)!.inside.append(box);
				box = null;
			}
			if (c.kind !== 'removed' && is[here + 1]) out.push(shell(is[++here]));
		}
		if (box && box.childNodes.length > 1) out.at(-1)!.inside.append(box);
	}
	return out.map((o) => o.dom);
}

/** A row of a comparison, as it shows. */
export function drawRow(row: Row, then: readonly PNode[], now: readonly PNode[]): Node[] {
	const was = then.slice(...row.then);
	const is = now.slice(...row.now);
	switch (row.kind) {
		case 'same':
			return is.map(drawBlock);
		case 'added':
			return is.map((b) => marked(b, 'added'));
		case 'removed':
			return was.map((b) => marked(b, 'removed'));
	}
	if (row.inner) {
		const { dom, inside } = shell(is[0]);
		const [a, b] = [childrenOf(was[0]), childrenOf(is[0])];
		for (const r of row.inner) inside.append(...drawRow(r, a, b));
		return [dom];
	}
	return drawWords(row.changes ?? [], was, is);
}

/** A text to read, as it is. */
export function drawBlocks(blocks: readonly PNode[]): Node[] {
	return blocks.map(drawBlock);
}
