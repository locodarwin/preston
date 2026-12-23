// The server reads a document's rows too, with a Yjs of its own: it writes the
// text that the search, the API and the history have, and makes one row of many. In
// whatever order the rows are, its text has to be the app's. These are the
// app's answers, which server/internal/ydoc/rows_test.go holds the server to:
//   UPDATE_VECTORS=1 npx vitest run src/lib/sync/serverRows.spec.ts
// And for many more, by hand, there and back:
//   ROWS_TO=/a/file COUNT=5000 FROM=0 npx vitest run src/lib/sync/serverRows.spec.ts
//   PRESTON_ROWS=/a/file PRESTON_ROWS_BACK=/another go test ./internal/ydoc -run Rows -v
//   ROWS_BACK=/another npx vitest run src/lib/sync/serverRows.spec.ts
import { readFileSync, writeFileSync } from 'node:fs';
import type { JSONContent } from '@tiptap/core';
import * as Y from 'yjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canonical } from '../docs/vectors';
import { putIn, type DocRow } from './docRows';
import { FRAGMENT } from './liveBody';
import { crossedRows, history } from './testRows';

/** Those that the server's own checks are there for (ydoc/yjs.go). */
const NEEDED = [9, 20653, 23430, 23395];

/** One history, as the server's test reads it. */
interface Case {
	name: string;
	damaged: boolean;
	/** The rows there are at first, and those that come after. */
	first: string[];
	late: string[];
	/** What the app shows of the first, and of all, and whether anything in either waits for more. */
	shows: { first: JSONContent; firstWaits: boolean; all: JSONContent; waits: boolean };
}
/** What the server made of one. */
interface Back {
	name: string;
	/** Those of its rows, first and late, that the server would take. */
	taken: number[];
	/** What it reads in those. */
	text: JSONContent;
	/** One row made of the first of those, and one of all; null where that would lose some of it. */
	first: string | null;
	all: string | null;
}

/** A document as the server reads one: whatever is in it, whether an editor would take it or not. */
function shownIn(doc: Y.Doc): JSONContent {
	const nodes = (parent: Y.XmlFragment): JSONContent[] =>
		parent.toArray().flatMap((n): JSONContent[] => {
			if (n instanceof Y.XmlText)
				return (n.toDelta() as { insert: unknown; attributes?: Record<string, object> }[])
					.filter((d) => typeof d.insert === 'string' && d.insert)
					.map((d) => ({
						type: 'text',
						text: d.insert as string,
						...(d.attributes && {
							marks: Object.entries(d.attributes).map(([type, attrs]) => ({ type, attrs }))
						})
					}));
			// Damage can put anything there, which neither side shows.
			if (!(n instanceof Y.XmlElement)) return [];
			return [{ type: n.nodeName, attrs: n.getAttributes(), content: nodes(n) }];
		});
	return { type: 'doc', content: nodes(doc.getXmlFragment(FRAGMENT)) };
}
function show(rows: DocRow[]) {
	const doc = new Y.Doc();
	putIn(doc, rows, null);
	return { text: shownIn(doc), waits: !!(doc.store.pendingStructs || doc.store.pendingDs) };
}
const asRows = (data: string[]): DocRow[] => data.map((d, i) => ({ id: `${i}`, data: d }));

function caseOf(name: string, first: DocRow[], late: DocRow[], damaged = false): Case {
	const [some, all] = [show(first), show([...first, ...late])];
	return {
		name,
		damaged,
		first: first.map((r) => r.data),
		late: late.map((r) => r.data),
		shows: { first: some.text, firstWaits: some.waits, all: all.text, waits: all.waits }
	};
}
function caseFrom(seed: number): Case {
	const { rows, first, damaged } = history(seed);
	return caseOf(
		`${seed}`,
		first,
		rows.filter((r) => !first.includes(r)),
		damaged
	);
}

/** Whether Yjs itself leaves words out of it, going row by row: those are what this is about. */
function tripsYjs(c: Case): boolean {
	const doc = new Y.Doc();
	doc.transact(() => {
		for (const data of [...c.first, ...c.late])
			Y.applyUpdate(doc, Uint8Array.from(Buffer.from(data, 'base64')));
	});
	return canonical(shownIn(doc)) !== canonical(c.shows.all);
}

describe('rows that the server reads', () => {
	beforeEach(() => void vi.spyOn(console, 'warn').mockImplementation(() => {}));
	afterEach(() => vi.restoreAllMocks());

	it('are what it is held to', () => {
		const crossed = crossedRows();
		const made = [
			caseOf('crossed', crossed, []),
			caseOf('crossed, the first of them late', crossed.slice(0, 3), crossed.slice(3))
		];
		const file = new URL('../../../../shared/row-vectors.json', import.meta.url);
		if (process.env.UPDATE_VECTORS) {
			// Each of these once lost something: bold, or words of damaged rows.
			for (const seed of NEEDED) made.push(caseFrom(seed));
			for (let seed = 1; made.length < 30; seed++) {
				const c = caseFrom(seed);
				if (c.damaged || JSON.stringify(c).length > 8_000) continue;
				// Most are ones that Yjs trips over, and there are few of those.
				if (tripsYjs(c) || seed <= 20) made.push(c);
			}
			writeFileSync(file, `${JSON.stringify(made, null, '\t')}\n`);
		}
		const kept = JSON.parse(readFileSync(file, 'utf8')) as Case[];
		expect(kept.slice(0, 2)).toEqual(JSON.parse(JSON.stringify(made.slice(0, 2))));
		expect(kept.filter((c) => !c.damaged && tripsYjs(c)).length).toBeGreaterThan(5);
		for (const c of kept) {
			expect(caseOf(c.name, asRows(c.first), asRows(c.late)).shows, c.name).toEqual(c.shows);
		}
	}, 120_000);

	const { ROWS_TO, ROWS_BACK } = process.env;
	const from = Number(process.env.FROM ?? 0);
	const seeds = Array.from({ length: Number(process.env.COUNT ?? 1000) }, (_, i) => from + i + 1);

	it.runIf(ROWS_TO)(
		'are written out',
		() => {
			const lines = seeds.flatMap((seed) => {
				try {
					return [JSON.stringify(caseFrom(seed))];
				} catch (err) {
					// Damage can be such that Yjs can't open it at all, before or now.
					if (history(seed).damaged) return [];
					throw err;
				}
			});
			writeFileSync(ROWS_TO!, lines.join('\n'));
			expect(lines.length).toBeGreaterThan(0);
		},
		600_000
	);

	it.runIf(ROWS_BACK)(
		'read the same once the server has made one of them',
		() => {
			const wrong: string[] = [];
			let [count, apart] = [0, 0];
			for (const line of readFileSync(ROWS_BACK!, 'utf8').split('\n')) {
				if (!line) continue;
				count++;
				const back = JSON.parse(line) as Back;
				const c = caseFrom(Number(back.name));
				const taken = back.taken.map((i) => [...c.first, ...c.late][i]);
				let want: string;
				try {
					want = canonical(show(asRows(taken)).text);
				} catch (err) {
					if (!c.damaged) throw err;
					want = '';
				}
				if (c.damaged) {
					// Each makes what it can of damage, which the server seldom gets to see.
					if (canonical(back.text) !== want) apart++;
					continue;
				}
				const late = back.taken
					.filter((i) => i >= c.first.length)
					.map((i) => c.late[i - c.first.length]);
				const is = (what: string, text: JSONContent) => {
					if (canonical(text) !== want) wrong.push(`${back.name} ${what}`);
				};
				is('read by the server', back.text);
				is('made one', show(asRows([back.all!])).text);
				is('made one, beside the rows', show(asRows([back.all!, ...taken])).text);
				if (!c.shows.firstWaits)
					is('the first made one, and the rest', show(asRows([...late, back.first!])).text);
			}
			console.log(`${count} histories back; ${apart} damaged ones read differently`);
			expect(wrong).toEqual([]);
		},
		600_000
	);
});
