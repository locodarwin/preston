// Text that the editor would delete for want of a line. Every block has its rules (a list's
// item begins with a paragraph), and the editor's tie to a live document deletes one that
// breaks them, words and all, as soon as the note is opened. Markdown can say more than that
// ("- # Boats"), and the server has made notes of it. What is missing is put in instead, an
// empty line mostly, before the editor looks.
import { Fragment, type Node as PNode, type NodeType, type Schema } from '@tiptap/pm/model';
import * as Y from 'yjs';

function made(node: PNode): Y.XmlElement {
	const el = new Y.XmlElement(node.type.name);
	for (const [name, value] of Object.entries(node.attrs))
		if (value !== null && value !== node.type.spec.attrs?.[name]?.default)
			el.setAttribute(name, value);
	const inside: Y.XmlElement[] = [];
	node.forEach((child) => void inside.push(made(child)));
	if (inside.length) el.insert(0, inside);
	return el;
}

const isEmpty = (el: Y.XmlElement): boolean =>
	el.toArray().every((c) => (c instanceof Y.XmlText ? !c.length : false));

/**
 * What to put into a block, and where, so that it keeps its rules, or null for an empty line
 * to take out: two windows that mend one block at the same moment both put one in, and there
 * may be room for one. The last place comes first.
 */
function missing(el: Y.XmlElement, type: NodeType): [number, Fragment | null][] {
	const out: [number, Fragment | null][] = [];
	let match = type.contentMatch;
	for (const [i, child] of el.toArray().entries()) {
		// Words among blocks, and blocks this version does not know, are not for a line to mend.
		const kind = child instanceof Y.XmlElement ? type.schema.nodes[child.nodeName] : undefined;
		if (!kind) return [];
		let next = match.matchType(kind);
		if (!next) {
			const fill = match.fillBefore(Fragment.from(kind.create()));
			next = (fill && match.matchFragment(fill)?.matchType(kind)) ?? null;
			if ((!fill || !next) && kind.inlineContent && isEmpty(child as Y.XmlElement)) {
				out.unshift([i, null]);
				continue;
			}
			if (!fill || !next) return [];
			out.unshift([i, fill]);
		}
		match = next;
	}
	const end = match.validEnd ? null : match.fillBefore(Fragment.empty, true);
	if (end?.size) out.unshift([el.length, end]);
	return out;
}

function fit(el: Y.XmlElement, schema: Schema, deep: boolean) {
	const type = schema.nodes[el.nodeName];
	if (!type || type.isLeaf || type.inlineContent) return;
	if (deep)
		for (const child of el.toArray()) if (child instanceof Y.XmlElement) fit(child, schema, true);
	for (const [at, fill] of missing(el, type)) {
		if (!fill) {
			el.delete(at, 1);
			continue;
		}
		const lines: Y.XmlElement[] = [];
		fill.forEach((n) => void lines.push(made(n)));
		el.insert(at, lines);
	}
}

/** Puts in what a live text is missing, now and with each change from elsewhere, until stopped. */
export function keepFitting(
	frag: Y.XmlFragment,
	schema: Schema,
	own: (origin: unknown) => boolean
): () => void {
	const each = (els: Iterable<unknown>, deep: boolean) => {
		for (const el of els) if (el instanceof Y.XmlElement) fit(el, schema, deep);
	};
	frag.doc!.transact(() => each(frag.toArray(), true), keepFitting);
	const changed = (events: Y.YEvent<Y.XmlElement>[], { origin, local }: Y.Transaction) => {
		// The editor's own changes fit already. What the Markdown view writes is put together
		// with other people's changes, and comes as an update.
		if (origin === keepFitting || (local && own(origin))) return;
		// All of what changed is read first: what is put in would count as part of it.
		const added = events.flatMap((e) =>
			[...e.changes.added].flatMap((item) => (item.deleted ? [] : item.content.getContent()))
		);
		const around = events.map((e) => e.target).filter((el) => !el._item?.deleted);
		frag.doc!.transact(() => {
			each(added, true);
			each(around, false);
		}, keepFitting);
	};
	frag.observeDeep(changed as never);
	return () => frag.unobserveDeep(changed as never);
}
