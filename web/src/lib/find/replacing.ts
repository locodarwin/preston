// Find and replace across the notes on this device: what would change, to look at first, and
// the change itself. Each note is changed in its live document, only where the words are, and
// its history gets the text as it was until then (editText with restore). Loaded with its page.
import { Transform } from '@tiptap/pm/transform';
import type { Node as PMNode } from '@tiptap/pm/model';
import { ApiError } from '../api/client';
import { editText, textNow } from '../components/history/putBack';
import { noteSchema } from '../components/history/read';
import { findIn, type Match } from '../docs/found';
import { isLocked, LOCKED_MESSAGE } from '../noteLock';
import { mayEdit } from '../subnotebookRole';
import { engine } from '../sync/engine.svelte';
import type { Note } from '../sync/entities';
import { bodyOf, STRETCH, turn } from './finder';
import { snippet, type Query, type Snippet } from './inText';

export interface FoundIn {
	note: Note;
	/** Each place, with the words around it. */
	places: Snippet[];
	/** Why this note can't be changed. */
	fixed: 'locked' | 'only read' | null;
}

export const CHANGED = 'It has been changed since. Look again.';

const docOf = (blocks: PMNode[]) => noteSchema().topNodeType.create(null, blocks);

/** The matches in a note's text, and what they look like. */
function seen(doc: PMNode, query: Query): { found: Match[]; places: Snippet[] } {
	const found = findIn(doc, query);
	const places = found.map((m) => {
		const line = doc
			.resolve(m.line)
			.parent.textBetween(0, doc.resolve(m.line).parent.content.size, undefined, '\ufffc');
		return snippet(line, { from: m.from - m.line, to: m.to - m.line });
	});
	return { found, places };
}
const said = (places: Snippet[]) => places.map((p) => `${p.before}\0${p.match}\0${p.after}`);

/**
 * Whether a text as Markdown may have it. Only a guess, never wrong when it says no: the
 * longest word that is asked for has to be in it, whatever marks are between its letters.
 */
export function mayHold(markdown: string, query: string): boolean {
	const [longest] = (query.match(/[\p{L}\p{N}]+/gu) ?? []).sort((a, b) => b.length - a.length);
	if (!longest) return true;
	const word = longest.toLowerCase();
	const plain = markdown.toLowerCase().replace(/<[^>\n]*>|\]\([^)\n]*\)|[\\*_~`[\]]/g, '');
	return plain.includes(word) || /&[#\w]+;/.test(markdown);
}

/** Looks through the notes, those changed last first, and says what it found as it goes. */
export async function lookThrough(
	ws: string,
	query: Query,
	/** A subnotebook, null for Unfiled, or everything. */
	place: string | null | undefined,
	say: (all: FoundIn[]) => void,
	stop: AbortSignal
): Promise<void> {
	const replica = engine.replica(ws);
	if (!replica || !query.text) return say([]);
	const notes = replica
		.allNotes()
		.filter((n) => replica.isLive(n.id) && (place === undefined || n.subnotebookId === place))
		.map((note) => ({ note, at: replica.noteClock(note.id) }))
		.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
	const out: FoundIn[] = [];
	let since = performance.now();
	for (const { note } of notes) {
		if (performance.now() - since > STRETCH) {
			say([...out]);
			await turn();
			since = performance.now();
		}
		if (stop.aborted) return;
		const row = replica.get('note', note.id);
		if (!row || !mayHold(bodyOf(replica, row), query.text)) continue;
		const blocks = textNow(ws, note.id);
		if (!blocks) continue;
		const { places } = seen(docOf(blocks), query);
		if (places.length)
			out.push({
				note,
				places,
				fixed: isLocked(note) ? 'locked' : mayEdit(ws, note.subnotebookId) ? null : 'only read'
			});
	}
	say(out);
}

/**
 * Replaces the places of one note that are picked, by their numbers. It must still say what was
 * looked at, or nothing in it changes. Returns what takes exactly that back.
 */
export async function replaceInNote(
	ws: string,
	{ note: { id }, places }: FoundIn,
	query: Query,
	text: string,
	which: ReadonlySet<number>
): Promise<(() => Promise<boolean>) | null> {
	const replica = engine.replica(ws);
	const note = replica?.note(id);
	if (!note || !replica!.isLive(id)) throw new ApiError('gone', 'This note is gone.', 0);
	if (isLocked(note)) throw new ApiError('note_locked', LOCKED_MESSAGE, 0);
	if (!mayEdit(ws, note.subnotebookId))
		throw new ApiError('forbidden', 'You can read this note, but not change it.', 0);
	return editText(ws, id, true, (now, write) => {
		const tr = new Transform(docOf(now));
		const { found, places: are } = seen(tr.doc, query);
		if (said(are).join('\n') !== said(places).join('\n')) throw new ApiError('changed', CHANGED, 0);
		const schema = noteSchema();
		// From the last, so that the places before stay where they are.
		for (let i = found.length - 1; i >= 0; i--) {
			if (!which.has(i)) continue;
			const { from, to } = found[i];
			const marks = tr.doc.resolve(from).marksAcross(tr.doc.resolve(to)) ?? undefined;
			if (text) tr.replaceWith(from, to, schema.text(text, marks));
			else tr.delete(from, to);
		}
		write([...tr.doc.children]);
	});
}
