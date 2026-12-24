// The `[[` menu: typing `[[` in a document offers
// notes to link to, or a new one under this, and
// narrows them as more is typed.
import type { Editor } from '@tiptap/core';
import { formatDate } from '../dates';
import { fullName, squeeze, type Named } from '../noteName';
import { noteHref, whereIs } from '../notes';
import type { Replica } from '../sync/replica.svelte';

/** The ways of writing a day that the server knows (notename.OfDay). */
const KNOWN = (['month-day', 'day-month', 'iso'] as const).map((dateFormat) => ({
	...{ dateFormat, weekStart: 'auto', clock: 'auto' }
})) as Parameters<typeof formatDate>[2][];

/**
 * What a new link to a note says: its full name, which the server changes as the note gets
 * another. It knows a day in English only: shown any other way, the day is written as
 * 2026-12-22, which reads the same everywhere.
 */
export function linkWords(note: Named): string {
	const name = fullName(note);
	if (!note.day || squeeze(note.title)) return name;
	const day = note.day;
	const isKnown = KNOWN.some(
		(style) => formatDate(day, { weekday: 'long', month: 'long', year: true }, style) === name
	);
	return isKnown ? name : day;
}

/** A note a link can point at. */
export interface LinkChoice {
	id: string;
	title: string;
	/** What the link will say. */
	words: string;
	href: string;
	/** Where it is: a subnotebook's name, or Unfiled. */
	where: string;
}

/**
 * The `[[` being typed before the caret, with what follows it so far: the
 * menu is open while this is found. from and to are the positions the
 * link replaces. `![[` shows the note there, and does not only link to it.
 */
export function linkAt(
	editor: Editor
): { query: string; from: number; to: number; isShown: boolean } | null {
	const { selection } = editor.state;
	if (!selection.empty) return null;
	const $from = selection.$from;
	if (!$from.parent.isTextblock || $from.parent.type.name === 'codeBlock') return null;
	const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '￼');
	const m = /(!?)\[\[([^[\]\n￼]{0,60})$/.exec(before);
	if (!m) return null;
	return { query: m[2], from: $from.pos - m[0].length, to: $from.pos, isShown: !!m[1] };
}

/** How well a title answers a query: lower is better, null for not at all. */
function rank(title: string, q: string): number | null {
	const t = title.toLowerCase();
	if (!q) return 2;
	if (t.startsWith(q)) return 0;
	if (t.split(/\s+/).some((w) => w.startsWith(q))) return 1;
	return t.includes(q) ? 2 : null;
}

/** The notes a query finds, best first, a note by its other names too. */
export function linkChoices(
	replica: Replica | undefined,
	query: string,
	/** The document's own note, which it does not link to. */
	except = '',
	most = 8
): LinkChoice[] {
	if (!replica) return [];
	const q = query.trim().toLowerCase();
	return replica
		.allNotes()
		.filter((note) => note.id !== except)
		.map((note) => {
			const title = fullName(note);
			const ranks = [title, ...note.aliases].map((n) => rank(n, q)).filter((r) => r !== null);
			return { note, title, r: ranks.length ? Math.min(...ranks) : null };
		})
		.filter((x) => x.r !== null)
		.sort((a, b) => a.r! - b.r! || a.title.localeCompare(b.title))
		.slice(0, most)
		.map(({ note, title }) => ({
			id: note.id,
			title,
			words: linkWords(note),
			href: noteHref(note),
			where: whereIs(replica, note)
		}));
}
