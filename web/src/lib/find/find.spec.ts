import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { dayStart } from './days';
import { fold, foldPlaces } from './fold';
import { firstIn, inOrder, plan, rank, type Around, type Found } from './match';
import { MAX_QUERY, parseQuery, type Term } from './query';
import { readAbout, readNames, readText, type Readable, textLines } from './read';

process.env.TZ = 'America/New_York';

type Note = Readable & {
	id: string;
	subnotebook: string;
	createdBy: string;
	changedBy: string;
	made: string;
	changed: string;
};
const vectors: {
	parse: [string, Term[]][];
	read: [string, string[]][];
	fold: [string, string][];
	differ: [string, string][];
	search: Pick<Around, 'places' | 'people' | 'me'> & {
		zone: string;
		notes: Note[];
		finds: [string, string[]][];
	};
} = JSON.parse(
	readFileSync(new URL('../../../../shared/search-vectors.json', import.meta.url), 'utf8')
);
const { places, people, me, notes, finds, zone } = vectors.search;
const around: Around = {
	...{ places, people, me, dayStart },
	...{ today: '2026-06-02', week: '2026-05-31' }
};
const read = (n: Note) => ({ names: readNames(n), about: readAbout(n), text: readText(n.body) });
const about = (n: Note) => ({
	subnotebookId: n.subnotebook || null,
	tags: n.tags,
	createdBy: n.createdBy,
	changedBy: n.changedBy,
	made: Date.parse(n.made),
	changed: Date.parse(n.changed)
});

function finding(typed: string, filters: Parameters<typeof plan>[1] = []): string[] {
	const asked = plan(parseQuery(typed), filters, around);
	const found: Found[] = [];
	for (const n of notes) {
		const how = asked.takes(about(n)) ? rank(read(n), asked) : 0;
		if (how) found.push({ id: n.id, rank: how, changed: Date.parse(n.changed) });
	}
	return found.sort(inOrder).map((f) => f.id);
}

describe('what is typed to search', () => {
	it.each(vectors.parse)('is read as on the server: %s', (typed, terms) => {
		expect(parseQuery(typed)).toEqual(terms);
	});
});

describe('the words in the Markdown of a note', () => {
	it.each(vectors.read)('are read as on the server: %s', (body, lines) => {
		expect(textLines(body)).toEqual(lines);
	});
});

describe('words as they are compared', () => {
	it.each(vectors.fold)('are folded as on the server: %s', (text, folded) => {
		expect(fold(text)).toBe(folded);
	});

	it.each(vectors.differ)('stay two words: %s and %s', (a, b) => {
		expect(fold(a)).not.toBe(fold(b));
	});

	it('say where in the text they are', () => {
		// But for Korean letters written in their parts, which are only made one together.
		for (const [text, folded] of vectors.fold.filter(([t]) => !/[\u1100-\u11ff]/.test(t))) {
			const places = foldPlaces(text);
			expect(places.folded).toBe(folded);
			expect(places.from).toHaveLength(folded.length + 1);
		}
		const { folded, from } = foldPlaces('Die Straße im Café');
		const at = folded.indexOf('cafe');
		expect('Die Straße im Café'.slice(from[at], from[at + 4])).toBe('Café');
	});
});

describe('the notes a search finds', () => {
	it('is in the time zone of the examples', () => {
		expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(zone);
	});

	it.each(finds)('are those the server finds: %s', (typed, ids) => {
		expect(finding(typed)).toEqual(ids);
	});

	it('are left out by what was picked', () => {
		expect(finding('roof', [{ kind: 'in', id: 'garden' }])).toEqual(['a1', 'a5']);
		expect(finding('', [{ kind: 'in', id: null }])).toEqual(['a6']);
		expect(finding('', [{ kind: 'tag', tag: 'house' }])).toEqual(['a5', 'a2']);
		expect(finding('', [{ kind: 'by', id: 'sam' }])).toEqual(['a4', 'a3']);
		expect(finding('', [{ kind: 'date', on: 'changed', when: 'today' }])).toEqual(['a6', 'a5']);
		expect(finding('', [{ kind: 'date', on: 'changed', when: 'week' }])).toEqual([
			'a6',
			'a5',
			'a4'
		]);
		expect(finding('', [{ kind: 'date', on: 'made', when: 'month' }])).toEqual([]);
		const days = { kind: 'date', on: 'changed', from: '2026-03-31', to: '2026-04-01' } as const;
		expect(finding('', [days])).toEqual(['a3', 'a2']);
		expect(finding('', [{ ...days, from: null }]).at(0)).toBe('a3');
	});

	it('are none by a filter of a later version', () => {
		expect(finding('', [{ kind: 'mood' } as never])).toEqual([]);
	});

	it('show the first word at the start of one, if any is', () => {
		expect(firstIn('proof of a roof', ['roof'])).toEqual({ at: 11, length: 4 });
		expect(firstIn('waterproof', ['roof'])).toEqual({ at: 6, length: 4 });
		expect(firstIn('a cold roof', ['roof', 'cold'])).toEqual({ at: 2, length: 4 });
		expect(firstIn('nothing', ['roof'])).toBeNull();
	});

	it('are found quickly in text made to be slow', () => {
		const start = performance.now();
		const bits = ['[', '![', '> ', '- ', '`', '` `` ', '<', '<!--', '&', '[a](', '\\', '**', '| '];
		for (const bit of [...bits, ' ', '# ', ' #', 'é', 'ro']) {
			readText(bit.repeat(1_000_000 / bit.length));
			parseQuery(bit.repeat(MAX_QUERY));
		}
		expect(performance.now() - start).toBeLessThan(5000);
	}, 30_000);
});
