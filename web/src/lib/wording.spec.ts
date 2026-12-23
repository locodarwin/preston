// What people read in the app calls things by the names Help does: notebook,
// subnotebook and note. The code has older names for them, which must not show.
import { globSync, readFileSync } from 'node:fs';
import { parse } from 'svelte/compiler';
import ts from 'typescript';
import { expect, it } from 'vitest';

const SRC = new URL('..', import.meta.url);
const OLD =
	/\b(librar(y|ies)|projects?|subpages?|chapters?|scenes?|manuscripts?|novels?|compendium|bibles?)\b/i;
/** Attributes nobody reads. */
const HIDDEN = /^(class|id|href|style|d|for|name|type|data-|src|key|icon|bind:|use:)/;
/** What is in the app, without its tests and the pages for whoever works on Preston. */
const files = globSync('**/*.{svelte,ts}', { cwd: SRC }).filter(
	(f) =>
		!/\.spec\.|\.pw\.|^routes[\\/]dev[\\/]|[\\/](harness|trial)[\\/]|schema\.d\.ts|vectors\.ts|service-worker/.test(
			f
		)
);

/** Text with a space in it, which names in code do not have. */
const isRead = (text: string) => /\S\s+\S/.test(text.trim());

function inCode(code: string, found: (text: string) => void) {
	const visit = (n: ts.Node) => {
		if (ts.isStringLiteralLike(n)) found(n.text);
		else if (ts.isTemplateExpression(n))
			found(n.head.text + n.templateSpans.map((s) => `\u2026${s.literal.text}`).join(''));
		ts.forEachChild(n, visit);
	};
	visit(ts.createSourceFile('x.ts', code, ts.ScriptTarget.Latest));
}

interface Part {
	type?: string;
	name?: string;
	data?: string;
	start?: number;
	end?: number;
	value?: unknown;
	nodes?: Part[];
}
function inComponent(source: string, found: (text: string) => void) {
	const root = parse(source, { modern: true });
	for (const script of [root.instance, root.module])
		if (script)
			inCode(source.slice(script.start, script.end).replace(/<\/?script[^>]*>/g, ''), found);
	const walk = (n: unknown) => {
		if (!n || typeof n !== 'object') return;
		if (Array.isArray(n)) return n.forEach(walk);
		const part = n as Part;
		if (part.type === 'Attribute' && HIDDEN.test(part.name ?? '')) return;
		if (part.type === 'Text' && part.data?.trim()) return found(` ${part.data} `);
		if (part.type === 'Attribute' && Array.isArray(part.value)) {
			const text = (part.value as Part[]).map((v) => v.data ?? '\u2026').join('');
			// One of small letters alone names another element.
			found(/^[a-z-]+$/.test(text) ? text : ` ${text} `);
			return walk((part.value as Part[]).filter((v) => v.type !== 'Text'));
		}
		if (part.type === 'Literal' && typeof part.value === 'string') return found(part.value);
		for (const [key, value] of Object.entries(n))
			if (!['metadata', 'loc', 'parent'].includes(key)) walk(value);
	};
	walk(root.fragment);
}

it('calls things by the names people know them by', { timeout: 60_000 }, () => {
	expect(files.length).toBeGreaterThan(200);
	const old: string[] = [];
	for (const f of files) {
		const source = readFileSync(new URL(f.replaceAll('\\', '/'), SRC), 'utf8');
		const found = (text: string) => {
			// An address or a selector is not read, nor a line of the browser's console.
			const words = text.replace(/[/#.[]?[\w-]*[/[\]=#][\w\-/[\]="]*/g, ' ').trim();
			if (OLD.test(words) && (isRead(words) || /^\s/.test(text)))
				old.push(`${f}: ${words.replace(/\s+/g, ' ').slice(0, 120)}`);
		};
		if (f.endsWith('.svelte')) inComponent(source, found);
		else inCode(source, found);
	}
	expect(old).toEqual([]);
});
