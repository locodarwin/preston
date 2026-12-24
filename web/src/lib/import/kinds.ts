/** What an import may be from, and what that is called. */
export const KINDS = {
	preston: 'Preston',
	dokuwiki: 'DokuWiki',
	evernote: 'Evernote',
	keep: 'Google Keep',
	joplin: 'Joplin',
	notion: 'Notion',
	mila: 'Mila',
	daphne: 'Daphne',
	markdown: 'your files'
};
export type ImportKind = keyof typeof KINDS;
