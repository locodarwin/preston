import type { JSONContent } from '@tiptap/core';

// The shape a book has outside the database: what exports read and imports
// make. Bodies are the editor's own JSON (docs/extensions.ts); a reader keeps
// the text of a node it does not know.

export const SECTION_KINDS = ['part', 'chapter', 'scene', 'matter'] as const;
export type SectionKind = (typeof SECTION_KINDS)[number];

// What a section is besides its kind. On a "matter" section it says which
// page it is; on a chapter, that it stands outside the numbering.
export const SECTION_ROLES = [
	'',
	'title-page',
	'copyright',
	'dedication',
	'epigraph',
	'contents',
	'foreword',
	'preface',
	'introduction',
	'prologue',
	'interlude',
	'epilogue',
	'afterword',
	'acknowledgments',
	'about-author',
	'also-by',
	'other'
] as const;
export type SectionRole = (typeof SECTION_ROLES)[number];

export interface BookSection {
	id: string;
	kind: SectionKind;
	role: SectionRole;
	title: string;
	// Whether a chapter or part takes a number.
	numbered: boolean;
	// False leaves the section, and everything in it, out of exports.
	included: boolean;
	body: JSONContent;
	children: BookSection[];
}

export interface BookFile {
	name: string;
	mime: string;
	bytes: Uint8Array;
}

export interface Book {
	id: string;
	title: string;
	subtitle: string;
	author: string;
	// A BCP 47 tag, such as "en-US".
	language: string;
	description: string;
	series: { name: string; number: string } | null;
	cover: BookFile | null;
	sections: BookSection[];
	// An image's bytes by its src, or null when it cannot be read.
	image: (src: string) => Promise<BookFile | null>;
}

// Something an import or export could not carry over, said to the person.
export interface Notice {
	kind: 'left-out' | 'changed' | 'missing';
	// Where: a file name, a page's path or a section's title.
	where: string;
	message: string;
	count: number;
}

// Images inside an imported body are named "import:<file name>" until saved.
export interface ImportedBook {
	title: string;
	author: string;
	sections: BookSection[];
	files: BookFile[];
	notices: Notice[];
}

// A page of a bible, from a wiki or a folder of files. Links between imported
// pages are "import-page:<path>", kept for pages that do not exist yet too.
export interface ImportedPage {
	path: string;
	parent: string | null;
	title: string;
	body: JSONContent;
}

export interface ImportedPages {
	pages: ImportedPage[];
	files: BookFile[];
	// Paths linked to that have no page.
	planned: string[];
	notices: Notice[];
}
