// What a comment box offers after / and how a reference shows.
import { linkChoices } from '../../docs/mentions';
import { headingsIn, slugOf } from '../../mentions';
import { attachmentOf } from '../../attachmentUrl';
import { engine } from '../../sync/engine.svelte';
import { waiting } from '../../sync/waiting.svelte';
import { madeAt } from '../../uuid';
import type { LinkTarget } from '../../links';
import { noteTitle } from '../../notes';

/** A note `/note` can refer to. */
export interface ReferenceChoice {
	id: string;
	title: string;
	href: string;
	where: string;
}

/** Where a comment box finds what slash commands refer to. */
export interface ReferenceSource {
	notes: (query: string) => ReferenceChoice[];
	/** A note's headings, which a reference can go to. */
	headings: (noteId: string) => string[];
}

/** The notes a comment can refer to. */
export function referenceSource(ws: string): ReferenceSource {
	const replica = () => engine.replica(ws);
	return {
		notes: (query: string) => linkChoices(replica(), query),
		headings: (noteId: string) => headingsIn(replica()?.note(noteId)?.body)
	};
}

/** What a reference shows now, or undefined for what this person cannot open. */
export function referenceTitle(ws: string) {
	return (target: LinkTarget): string | undefined => {
		const p = engine.replica(ws)?.note(target.id);
		return p && noteTitle(p);
	};
}

/** A note's heading now, by the slug a link to a section of it ends with. */
export function referenceSection(ws: string) {
	return (noteId: string, slug: string): string | undefined =>
		headingsIn(engine.replica(ws)?.note(noteId)?.body).find((h) => slugOf(h) === slug);
}

/** How long a comment's picture may be on its way, in milliseconds: then it is only the words written. */
const ON_ITS_WAY = 30 * 24 * 60 * 60_000;

/**
 * Which images a comment on a note shows: those of that note's own files,
 * in this notebook, or on their way there. Any other stays the words written.
 */
export function imageShows(ws: string, noteId: string) {
	return (src: string): boolean => {
		const a = attachmentOf(src);
		if (!a || a.ws !== ws) return false;
		const replica = engine.replica(ws);
		if (replica?.noteAttachments(noteId).some((f) => f.id === a.id)) return true;
		// Of another note, or taken out.
		if (replica?.get('note_attachment', a.id)) return false;
		const made = madeAt(a.id);
		return waiting.has(a.id) || (made !== null && Date.now() - made < ON_ITS_WAY);
	};
}
