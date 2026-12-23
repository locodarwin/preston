// What the manuscript editor needs from whatever keeps the book: its
// sections, each one's live document, and who else is here. The editor knows
// nothing of the sync engine. memory.ts is an implementation for tests and the
// harness; the app's own wraps the replica and sync/docs.ts.
import type * as Y from 'yjs';
import type { SectionKind, SectionRole } from '../book/types';
import type { TreeSection } from '../book/tree';

/** The fragment of a section's Yjs document that holds its text (sync/liveBody.ts). */
export const FRAGMENT = 'default';

/** A section as the editor reads it: the replica's Section has these fields. */
export interface SectionRow extends TreeSection {
	/** False leaves it, and what is in it, out of the finished book. */
	included: boolean;
}

/** A place among sections: a parent, and the sort keys of the siblings around it. */
export interface SectionPlace {
	parentId: string | null;
	before: string | null;
	after: string | null;
	/** The sort key it had there before, for a move back. A new one is made without it. */
	key?: string;
}

export interface NewSection {
	kind: SectionKind;
	role?: SectionRole;
	title?: string;
	numbered?: boolean;
	included?: boolean;
}

/** Words that arrived with nowhere to go (lost.ts), and whose they were. */
export interface LostText {
	/** Their first letter's place in the document: the same for all who had them sent in the same pieces. */
	key: string;
	sectionId: string;
	text: string;
	/** The user who typed it, or null when it is not known. */
	author: string | null;
	why: 'text-removed' | 'section-removed';
}

/** Someone else with the book open. A cursor's ends are Yjs relative positions, as JSON. */
export interface Peer {
	/** One for each window they have open. */
	id: string;
	userId: string;
	name: string;
	/** A palette color's name (theme/palette.ts). */
	color: string;
	cursor: PeerCursor | null;
}

export interface PeerCursor {
	sectionId: string;
	anchor: unknown;
	head: unknown;
}

export type SourceEvent =
	/** Sections were added, removed, moved, renamed or changed, here or elsewhere. */
	| { type: 'sections' }
	/** A section's document was replaced by another (typing the server refused was taken back). */
	| { type: 'replaced'; sectionId: string }
	/** Changes to several documents follow, and belong together on the page until 'arrived'. */
	| { type: 'arriving' }
	| { type: 'arrived' }
	| { type: 'lost'; lost: LostText }
	| { type: 'peers' }
	| { type: 'readonly' };

export interface BookSource {
	/** The book's language, a BCP 47 tag: "en-US". */
	readonly language: string;
	/** Whether this person may not change the book now. */
	readonly readOnly: boolean;

	/**
	 * Every section that is in the book, in sort order: none that is in the
	 * trash. One whose parent is there, and is not itself, stands at the top.
	 */
	sections(): readonly SectionRow[];

	/** Reads these sections' documents, so doc() has them. */
	load(ids: string[]): Promise<void>;
	/**
	 * A section's live document, or undefined while it has not been read.
	 * The source keeps every change made to it whose origin is not the
	 * source's own, and applies what comes from elsewhere with receive()
	 * (lost.ts) under an origin of its own. What one person sent letter by
	 * letter goes to receive() merged (Y.mergeUpdates), or words that are lost
	 * come out letter by letter too. A document stays the same object, through
	 * the trash and back, until a 'replaced' event says otherwise.
	 */
	doc(id: string): Y.Doc | undefined;
	/**
	 * Whether a section's text may only be read for now: it was written
	 * somewhere that makes no live document, and the server's is on its way.
	 */
	locked?(id: string): boolean;
	/**
	 * Saves everything typed so far, before it returns: the page may be going
	 * away. restored is a section whose text was just put back as it was once,
	 * and not typed: its history has it apart from the typing before it.
	 */
	save(restored?: string): void;

	// Changes to the sections. Each shows in sections(), and doc() has a new
	// section's empty document, by the time the call returns; saving goes on
	// behind. Undo of these is the editor's, so they stay out of the app's own.
	create(section: NewSection, place: SectionPlace): string;
	update(id: string, fields: { title?: string; numbered?: boolean; included?: boolean }): void;
	move(id: string, place: SectionPlace): void;
	/** To the trash, with everything in it. */
	trash(id: string): void;
	/** Back from the trash, with what went with it, to where it was. */
	restore(id: string): void;
	/**
	 * Runs changes that belong together (a split takes words out of one
	 * section and puts them in another): they are saved in one write, so a
	 * crash keeps all of them or none.
	 */
	together(change: () => void): void;

	/** Everyone else with the book open. */
	peers(): readonly Peer[];
	/** Says where this person's cursor is; null when it is not in the text. */
	setCursor(cursor: PeerCursor | null): void;

	/** Calls back on every event, until the returned function is called. */
	subscribe(listener: (event: SourceEvent) => void): () => void;
}
