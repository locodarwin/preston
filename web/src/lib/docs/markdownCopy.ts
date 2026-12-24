// A document's own copy for its Markdown view. The view writes a whole
// document at a time, from the text as it was when it was last read. Written
// straight into the note, that would take out whatever came in since: what
// someone else typed, or this person in another window. So it is written into a
// copy as old as that text, as another device would have it, and only what
// changed there goes to the note, which puts the two together as it does what
// any two devices send.
import { ySyncPluginKey, yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import type { JSONContent } from '@tiptap/core';
import type { Node, Schema } from '@tiptap/pm/model';
import { Transform } from '@tiptap/pm/transform';
import * as Y from 'yjs';
import { writeText } from '../livetext/write';
import { FRAGMENT } from '../sync/liveBody';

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
		this.#copy.transact(() => writeText(this.#copy.getXmlFragment(FRAGMENT), doc));
		// The origin the editor's own typing has, so that Undo takes it back.
		Y.applyUpdate(this.note, Y.encodeStateAsUpdate(this.#copy, before), ySyncPluginKey);
	}

	destroy() {
		this.#copy.destroy();
	}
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

/**
 * Where a place in a text is once another has taken its place: by the words
 * before it when they are the same, and otherwise by those after it.
 */
export function placeIn(before: string, after: string, pos: number): number {
	let same = 0;
	while (same < before.length && same < after.length && before[same] === after[same]) same++;
	if (pos <= same) return pos;
	let end = 0;
	while (
		end < before.length - same &&
		end < after.length - same &&
		before[before.length - 1 - end] === after[after.length - 1 - end]
	)
		end++;
	return pos >= before.length - end ? pos + after.length - before.length : same;
}
