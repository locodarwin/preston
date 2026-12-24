import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JSONContent } from '@tiptap/core';
import { describe, expect, it } from 'vitest';
import kept from '../../../../shared/doc-random.json';
import { blocksOfText, readsWhole } from '../components/history/read';
import { asMarkdownHolds, randomDoc, wordsIn } from './randomDocs';
import { canonical, parseMarkdown, schema } from './vectors';
import { serverMarkdown, writeMarkdown } from './writeMarkdown';

// Any document the editor allows, written as Markdown here and by the server, and read by
// both: the same words in the same order, and the same blocks. shared/doc-random.json has
// some, with what the server made of them, which server/internal/ydoc/random_test.go holds
// it to. After a change to either side: `PRESTON_DOCS=keep npx vitest --run docRandom`.
// To try many: `PRESTON_DOCS=1-5000 npx vitest --run docRandom` (it runs the Go test itself).

interface Case {
	seed: number;
	json: JSONContent;
	/** What the app writes, where that is not what the server writes. */
	web?: string;
	/** What the server writes. */
	md?: string;
	/** What the server reads from its own words, and from the app's, where it is not json. */
	read?: JSONContent;
	readWeb?: JSONContent;
}

const KEPT = Array.from({ length: 60 }, (_, i) => i + 1);
const file = new URL('../../../../shared/doc-random.json', import.meta.url).pathname;

function make(seed: number): Case {
	const { json } = randomDoc(seed);
	schema.nodeFromJSON(json).check();
	const web = writeMarkdown(json);
	return { seed, json, ...(web === serverMarkdown(json) ? {} : { web }) };
}

/** Has the server write and read them. */
function byServer(cases: Case[], at: string): Case[] {
	writeFileSync(at, JSON.stringify(cases));
	execFileSync('go', ['test', '-count=1', '-run', 'TestRandomDocs', './internal/ydoc', '-update'], {
		cwd: new URL('../../../../server', import.meta.url).pathname,
		env: { ...process.env, PRESTON_DOCS_FILE: at }
	});
	return JSON.parse(readFileSync(at, 'utf8'));
}

const wanted = process.env.PRESTON_DOCS ?? '';
let cases = kept as Case[];
if (wanted === 'keep') cases = byServer(KEPT.map(make), file);
else if (wanted) {
	const [from, to] = wanted.split('-').map(Number);
	const dir = mkdtempSync(join(tmpdir(), 'preston-docs-'));
	cases = byServer(
		Array.from({ length: (to || from) - from + 1 }, (_, i) => make(from + i)),
		join(dir, 'docs.json')
	);
	rmSync(dir, { recursive: true });
}

/** What is wrong with a document that was written and read again. */
function wrong(c: Case, back: JSONContent, md: string): string | null {
	const [was, is] = [wordsIn(c.json).join(' '), wordsIn(back).join(' ')];
	const say = (what: string, a: string, b: string) =>
		`${what}, seed ${c.seed}\n${md}\n-- was\n${a}\n-- is\n${b}`;
	if (was !== is) return say('WORDS', was, is);
	const [a, b] = [asMarkdownHolds(c.json), asMarkdownHolds(back)].map(canonical);
	return a === b ? null : say('blocks', a, b);
}

describe('documents at random, as Markdown', () => {
	it('are the ones kept, written here as the server writes them', () => {
		for (const c of cases) {
			const { json, web } = make(c.seed);
			expect(c.json, `seed ${c.seed}`).toEqual(json);
			expect(c.web, `seed ${c.seed}`).toBe(web);
			expect(serverMarkdown(json), `seed ${c.seed}`).toBe(c.md);
		}
	});

	it('can be put back from the history', () => {
		const short = cases.filter(({ md }) => !readsWhole(md!, blocksOfText(md!)));
		expect(short.map((c) => `seed ${c.seed}\n${c.md}`)).toEqual([]);
	}, 60_000);

	it.each<[string, (c: Case) => [JSONContent, string]]>([
		['the server wrote and the app reads', (c) => [parseMarkdown(c.md!), c.md!]],
		['the app wrote and it reads', (c) => [parseMarkdown(c.web ?? c.md!), c.web ?? c.md!]],
		['the server wrote and it reads', (c) => [c.read ?? c.json, c.md!]],
		['the app wrote and the server reads', (c) => [c.readWeb ?? c.read ?? c.json, c.web ?? c.md!]]
	])(
		'are what they were once %s them',
		(_, read) => {
			const all = cases.flatMap((c) => wrong(c, ...read(c)) ?? []);
			// The shortest says the most.
			all.sort((a, b) => a.length - b.length);
			expect(
				`${all.length} of ${cases.length}\n${all.slice(0, Number(process.env.SHOW ?? 1)).join('\n\n')}`
			).toBe(`0 of ${cases.length}\n`);
		},
		60_000
	);
});
