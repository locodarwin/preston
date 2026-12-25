// Preston began as a copy of an app for writing books. Nothing of that app may
// be left in what is kept here: not in a file or its name, the database's
// schema (server/internal/db/migrations) or the API (shared/openapi.yaml).
// A name is read by its parts, so library_id and LibraryId both hold "library".
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const root = join(import.meta.dirname, '../../..');

/** The words of that app and of books, and its names for notes where they are more than "page". */
const LEFTOVER = new RegExp(
	`\\b(?:${[
		'daphne',
		'librar(?:y|ies)',
		'projects?',
		'wikis?',
		'bibles?',
		'compendi(?:um|ums|a)',
		'books?',
		'manuscripts?',
		'chapters?',
		'scenes?',
		'series',
		'synops[ie]s',
		'novels?',
		'novelists?',
		'writers?',
		'in the story',
		'co ?authors?',
		'writing (?:sub ?)?notebooks?',
		'sub ?pages?',
		'pages? (?:ids?|threads?|comments?|fields?|templates?|attachments?|drawings?|files?|updates?|versions?|move|locked)'
	].join('|')})\\b`,
	'i'
);

/** Files not looked in, and why. */
const NOT_READ: RegExp[] = [
	// Words anybody may spell.
	/^web\/static\/dictionaries\//,
	// The names of other people's packages, and of the platform's own permissions.
	/(?:^|\/)(?:package-lock\.json|go\.sum|Cargo\.lock)$/,
	/^desktop\/src-tauri\/gen\//,
	// This file, which has to say them.
	/^web\/src\/lib\/leftovers\.spec\.ts$/
];

/** What a word also means, where it does: the files (all when left out), and the words as they stand there. */
const ALLOWED: { why: string; in?: RegExp; words: RegExp }[] = [
	{ why: 'the app notes are imported from', words: /doku[ -]?wiki/gi },
	{
		why: "that app's wiki, and [[wiki links]], as an import reads them",
		in: /^web\/src\/lib\/(?:import|components\/exchange)\//,
		words: /wikis?/gi
	},
	{
		why: 'the apps that notes are imported from, and what those call things',
		in: /^web\/src\/lib\/import\/(?:daphne|mila|kinds|index|sources\.spec)\.ts$|^web\/src\/lib\/components\/exchange\/ImportDialog\.svelte$|^web\/src\/lib\/help\/(?:topics\/import-and-export\.svelte|index\.ts)$/,
		words:
			/daphne|\bwikis?\b|\bproject_id\b|\bprojects?\b|\blibrary\b|\bbooks?\b|\bcompendium\b|\bmanuscript\b|kind: "scene"|\bpage[_-](?:attachments?|drawings?|comments?|id)\b/gi
	},
	{
		why: "Playwright's projects",
		in: /^(?:web\/.+\.config\.ts|web\/e2e\/.+|Makefile|\.github\/workflows\/.+)$/,
		words:
			/\bprojects: \[|\bbase\.projects\b|--project\b|\.project\.(?:use|name)\b|\bThe last project\b/g
	},
	{
		why: "TypeScript's and Svelte's projects and libraries",
		in: /^web\/(?:eslint\.config\.js|vite\.config\.ts)$/,
		words: /TypeScript projects|\bprojectService\b|the project, except for libraries/g
	},
	{
		why: 'the code this app imports',
		in: /^web\/scripts\/(?:startup|later)-chunks\.mjs$/,
		words: /\blibraries\b|\bLIBRARY\b/g
	},
	{ why: "Docker's own images", words: /\bdocker\.io\/library\//g },
	{
		why: 'what Unraid, Docker Compose and network drives call an app',
		in: /^(?:deploy\/unraid\/preston\.xml|docs\/hosting\.md)$/,
		words: /<\/?Project>|name their project\b|, Project, Create/g
	},
	{
		why: 'what bytes are written to, in Go: an io.Writer, an http.ResponseWriter',
		in: /\.go$/,
		words: /Writers?(?=Level|\b)|\btabwriter\b|\b(?:real|pipe's|socket's|backup's|A) writer\b/g
	},
	{
		why: 'what makes a zip, in Rust',
		in: /^desktop\/src-tauri\/src\/(?:folder_copy|moving)\.rs$/,
		words: /\bZipWriter\b/g
	},
	{
		why: "SQLite's one writer at a time",
		in: /^server\/internal\/db\/writes(?:_test)?\.go$/,
		words: /writers?/gi
	},
	{ why: 'how two edits of a field are settled', words: /last[ -]?writer[ -]?wins/gi },
	{
		why: 'the colors of charts, as charts call them',
		in: /^(?:shared\/theme-|server\/internal\/accounts\/theme|web\/)/,
		words: /chart-series-|chart(?:'s)? series|"(?:First|Second|Third|Fourth|Fifth|Sixth) series"/gi
	},
	{
		why: 'a name the spelling checker is tested with',
		in: /^web\/src\/lib\/spelling\/hunspell\/cases\.ts$/,
		words: /OpenBook\.org/g
	},
	{
		why: 'what emoji are called',
		in: /^web\/src\/lib\/docs\/emojiList\.ts$/,
		words: /\brice_scene\b|\b(?:(?:closed|open|green|blue|orange)_)?books?\b|\blibrary\b/g
	}
];

/** A line or a path with every name in it apart: noteId, note_id and note-id are all "note id". */
const parts = (text: string) =>
	text
		.replace(/([a-z\d])([A-Z])/g, '$1 $2')
		.replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
		.replace(/[_-]+/g, ' ');

function leftover(file: string, text: string): string | undefined {
	for (const { in: where, words } of ALLOWED)
		if (!where || where.test(file)) text = text.replace(words, ' ');
	return LEFTOVER.exec(parts(text))?.[0];
}

it('finds a word in every way a name is written', () => {
	for (const text of [
		'library_id',
		'newLibraryID',
		'LIBRARY',
		'/projects/x',
		'ProjectRole',
		'page_id',
		'My Writing Notebook',
		'Date in the story'
	])
		expect(leftover('a.ts', text), text).toBeTruthy();
	for (const text of ['notebook_id', 'projected', 'the page', 'bookmark', 'rewrite', 'miniseries'])
		expect(leftover('a.ts', text), text).toBeUndefined();
});

it('nothing is left of the app this one was made from', () => {
	const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
		.split('\0')
		.filter((f) => f && !NOT_READ.some((not) => not.test(f)));
	expect(files).toContain('shared/openapi.yaml');
	expect(files.some((f) => /^server\/internal\/db\/migrations\/.+\.sql$/.test(f))).toBe(true);
	const found: string[] = [];
	for (const file of files) {
		const named = leftover(file, file);
		if (named) found.push(`${file}: "${named}" in its name`);
		let bytes: Buffer;
		try {
			bytes = readFileSync(join(root, file));
		} catch {
			// Deleted, and not committed yet.
			continue;
		}
		// Pictures, fonts and the like.
		if (bytes.includes(0)) continue;
		bytes
			.toString('utf8')
			.split('\n')
			.forEach((line, i) => {
				const word = leftover(file, line);
				if (word) found.push(`${file}:${i + 1}: "${word}" in ${line.trim().slice(0, 120)}`);
			});
	}
	expect(found).toEqual([]);
});
