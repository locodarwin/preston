// Who makes a line in a live document makes its text too, empty as it is: two people who
// begin to write in it at once then write in one text, and not each in their own.
import type { Schema } from '@tiptap/pm/model';
import * as Y from 'yjs';

/** Gives the lines written since a state of the document, and still empty, their text. */
export function fillLines(doc: Y.Doc, from: number, schema: Schema) {
	const empty: Y.XmlElement[] = [];
	const structs = doc.store.clients.get(doc.clientID) ?? [];
	if (!structs.length || Y.getState(doc.store, doc.clientID) <= from) return;
	for (let i = Y.findIndexSS(structs, from); i < structs.length; i++) {
		const item = structs[i];
		if (!(item instanceof Y.Item) || item.deleted || !(item.content instanceof Y.ContentType))
			continue;
		const { type } = item.content;
		if (type instanceof Y.XmlElement && !type.length && schema.nodes[type.nodeName]?.isTextblock)
			empty.push(type);
	}
	for (const line of empty) line.insert(0, [new Y.XmlText()]);
}
