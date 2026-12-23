// A draft is the whole book as it was at one moment, under a name. What is
// in it never changes: only its name, its note, and whether it is in the
// trash. These are the shapes the screens work with, the same for a draft
// and for the book as it is now.
import type { SectionKind, SectionRole } from '../book/types';

/** What someone is in a book, as the server's table has it (authz/book.go). */
export type BookRole = 'owner' | 'co_author' | 'editor' | 'commenter' | 'reader';

/** The names on the title page. */
export interface BookNames {
	title: string;
	subtitle: string;
	author: string;
}

export interface Draft {
	id: string;
	projectId: string;
	name: string;
	note: string;
	createdBy: string;
	/** When the book was frozen, as an ISO time. */
	madeAt: string;
	words: number;
	/** How many sections it has. */
	sections: number;
	book: BookNames;
	/** Made by a restore, of the book as it was just before. */
	automatic: boolean;
	deletedAt: string | null;
	/**
	 * saved: the server has it. waiting: it is on this device and goes when it
	 * can. refused: the server would not take it, and `problem` says why; it is
	 * on this device still, and can be sent again or thrown away.
	 */
	state: 'saved' | 'waiting' | 'refused';
	problem: string;
	/** It waits for the server to be updated: the one there is has no drafts. */
	oldServer?: boolean;
}

/** A section as a draft holds it, without its text. */
export interface DraftSection {
	id: string;
	parentId: string | null;
	kind: SectionKind;
	role: SectionRole;
	title: string;
	synopsis: string;
	numbered: boolean;
	included: boolean;
	sortKey: string;
	words: number;
	/** Names its text: two sections with one hash have the same text. */
	hash: string;
	/** It was in the trash: a restore was about to bring it back, and keeps it as it was there. */
	trashed?: boolean;
}

/** A whole book to read or compare: a draft, or the book as it is now. */
export interface BookText {
	/** The draft's ID, or null for the book as it is now. */
	draftId: string | null;
	names: BookNames;
	/** In reading order, parents before what is in them. */
	sections: DraftSection[];
	/** What was in the trash and not in the book, which only a draft that a restore made has. */
	trashed: DraftSection[];
	/** A section's text as Markdown; empty for one that is not in it. */
	textOf(sectionId: string): string;
}

/** What became of one section between two books. */
export interface SectionChange {
	/** As it was, or null for one that was added. */
	before: DraftSection | null;
	/** As it is after, or null for one that was removed. */
	after: DraftSection | null;
	/** It is under another section, or in another order among those both have. */
	moved: boolean;
	renamed: boolean;
	/** Its words or their formatting differ, and not only how they are written down. */
	textChanged: boolean;
	/** Its synopsis, kind, role, numbering or place in exports differs. */
	detailsChanged: boolean;
}

export interface BookChanges {
	/**
	 * Every section of either book in the order of the later one, each removed
	 * one where it was, those without a change too.
	 */
	sections: SectionChange[];
	namesChanged: boolean;
	/** Nothing at all differs. */
	same: boolean;
}
