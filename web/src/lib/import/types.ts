import type { JSONContent } from '@tiptap/core';

// What an import makes before anything is saved. Bodies are the editor's own
// JSON (docs/extensions.ts).

export interface ImportedFile {
	name: string;
	mime: string;
	bytes: Uint8Array;
}

// Something an import could not carry over, said to the person.
export interface Notice {
	kind: 'left-out' | 'changed' | 'missing';
	// Where: a file name or a page's path.
	where: string;
	message: string;
	count: number;
}

// A page from a wiki or a folder of files. Links between imported pages are
// "import-page:<path>", kept for pages that do not exist yet too. Images in a
// body are named "import:<file name>" until saved.
export interface ImportedPage {
	path: string;
	parent: string | null;
	title: string;
	body: JSONContent;
}

export interface ImportedPages {
	pages: ImportedPage[];
	files: ImportedFile[];
	// Paths linked to that have no page.
	planned: string[];
	notices: Notice[];
}
