// A document's own copy for its Markdown view. The view writes a whole
// document at a time, from the text as it was when it was last read. Written
// straight into the note, that would take out whatever came in since: what
// someone else typed, or this person in another window. So it is written into a
// copy as old as that text, as another device would have it, and only what
// changed there goes to the note, which puts the two together as it does what
// any two devices send.
import {
	initProseMirrorDoc,
	updateYFragment,
	ySyncPluginKey,
	yXmlFragmentToProsemirrorJSON
} from '@tiptap/y-tiptap';
import type { JSONContent } from '@tiptap/core';
import type { Schema } from '@tiptap/pm/model';
import { Transform } from '@tiptap/pm/transform';
import * as Y from 'yjs';
import { FRAGMENT } from '../sync/liveBody';
import { fillLines } from './fillLines';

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

	/** Makes the copy say this, and sends the note what that changed, as an edit of this person's. */
	write(json: JSONContent) {
		const { schema } = this;
		const before = Y.encodeStateVector(this.#copy);
		const fragment = this.#copy.getXmlFragment(FRAGMENT);
		const { doc: was, meta } = initProseMirrorDoc(fragment, schema);
		// Put in as the editor puts in a whole text, which fits it to what a note can hold.
		const note = was.content.size ? was : schema.topNodeType.createAndFill()!;
		const said = json.content?.length
			? schema.nodeFromJSON(json)
			: schema.topNodeType.createAndFill()!;
		const { doc } = new Transform(note).replaceWith(0, note.content.size, said.content);
		const from = Y.getState(this.#copy.store, this.#copy.clientID);
		this.#copy.transact(() => {
			updateYFragment(this.#copy, fragment, doc, meta);
			fillLines(this.#copy, from, schema);
		});
		// The origin the editor's own typing has, so that Undo takes it back.
		Y.applyUpdate(this.note, Y.encodeStateAsUpdate(this.#copy, before), ySyncPluginKey);
	}

	destroy() {
		this.#copy.destroy();
	}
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
