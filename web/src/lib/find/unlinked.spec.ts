import { describe, expect, it } from 'vitest';
import { noteSchema } from '../components/history/read';
import { renderCases } from '../docs/vectors';
import { serverMarkdown } from '../docs/writeMarkdown';
import { linesOf } from '../docs/wordsAt';
import { linesApart, namesToFind, placesIn } from './unlinked';

const note = (title: string, aliases: string[] = [], body = '') => ({ title, aliases, body });
const found = (body: string, ...names: string[]) => {
	const lines = linesApart(body);
	return placesIn(lines, namesToFind(note(names[0], names.slice(1)))).map((p) =>
		lines[p.line].text.slice(p.from, p.to)
	);
};

describe('the names a note is looked for by', () => {
	it('are its title or first line, and its other names, the longest first', () => {
		expect(namesToFind(note(' Cold  Frame ', ['Café', 'cold frame']))).toEqual([
			'cold frame',
			'cafe'
		]);
		expect(namesToFind(note('', [], '# Order glass\n\nSoon.'))).toEqual(['order glass']);
	});
	it('are not so short that every text has them', () => {
		expect(namesToFind(note('To', ['A.', '---', 'Ann']))).toEqual(['ann']);
		expect(namesToFind(note('庭園', ['庭']))).toEqual(['庭園']);
		expect(namesToFind(note(''))).toEqual([]);
	});
});

describe('where they stand in a text', () => {
	it('as whole words, whatever the capitals and accents', () => {
		expect(found('COLD FRAME, cold frames, a scold frame, Cold\u00a0Fráme.', 'Cold frame')).toEqual(
			['COLD FRAME', 'Cold Fráme']
		);
		expect(found('Straße und Strass und strasse', 'Strasse')).toEqual(['Straße', 'strasse']);
		expect(found('昨日庭園で会った', '庭園')).toEqual(['庭園']);
	});
	it('over bold, but not in a link, code, an address or a comment', () => {
		expect(found('The **cold** frame and `cold frame`.', 'Cold frame')).toEqual(['cold frame']);
		expect(found('[the cold frame](/notes?note=x) [cold](/x) frame', 'Cold frame')).toEqual([]);
		expect(found('```\ncold frame\n```\n\n<!-- cold frame -->', 'Cold frame')).toEqual([]);
		expect(found('<https://x.org/cold> ![cold](x)', 'cold')).toEqual([]);
	});
	it('in one cell of a table, never over two', () => {
		expect(found('| cold | frame |\n| --- | --- |\n| a cold frame | x |', 'Cold frame')).toEqual([
			'cold frame'
		]);
	});
	it('over a line that is broken, but not from one paragraph of a cell to the next', () => {
		expect(found('The cold\\\nframe.', 'Cold frame')).toEqual(['cold frame']);
		expect(found('| cold<br>frame | cold<br><br>frame |', 'Cold frame')).toEqual(['cold frame']);
	});
	it('once each, the longer name before one inside it', () => {
		expect(found('The cold frame, and a frame.', 'Frame', 'Cold frame')).toEqual([
			'cold frame',
			'frame'
		]);
	});
});

it('is the same in the document as in the Markdown the server writes from it', () => {
	const schema = noteSchema();
	let seen = 0;
	for (const { name, json } of renderCases()) {
		const doc = schema.nodeFromJSON(json);
		const words = new Set(doc.textContent.match(/\p{L}{3,}/gu) ?? []);
		const names = [...words].slice(0, 12);
		for (const word of names) {
			const lines = linesOf(doc);
			const there = placesIn(lines, namesToFind(note(word)));
			const said = (all: { text: string }[], places: typeof there) =>
				places.map((p) => all[p.line].text.slice(p.from, p.to));
			const md = linesApart(serverMarkdown(json));
			expect(said(md, placesIn(md, namesToFind(note(word)))), `${name}: ${word}`).toEqual(
				said(lines, there)
			);
			seen += there.length;
		}
	}
	expect(seen).toBeGreaterThan(300);
});
