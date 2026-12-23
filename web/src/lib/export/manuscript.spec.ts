import { describe, expect, it } from 'vitest';
import type { Book } from '../book/types';
import { exportManuscript, roundedWords, surnameOf, type ManuscriptOptions } from './manuscript';
import {
	all,
	body,
	bookOf,
	DATE,
	everything,
	fullBook,
	p,
	parseXml,
	section,
	textOf,
	unzipText,
	type Element
} from './testBook';

async function make(book: Book, options: ManuscriptOptions) {
	const result = await exportManuscript(book, { date: DATE, ...options });
	const files = await unzipText(result.bytes, /\.(xml|rels)$/);
	const xml = Object.fromEntries(Object.entries(files).map(([n, text]) => [n, parseXml(text)]));
	const document = xml['word/document.xml'];
	return { ...result, xml, document, lines: all(document, 'w:p') };
}
const styleOf = (e: Element) => all(e, 'w:pStyle')[0]?.attrs['w:val'];
const who = {
	name: 'Wren B. Aldous',
	contact: '12 Example Lane\nwren@example.com',
	penName: 'W. Aldous Jr.'
};
const words = (n: number) => body(p(Array.from({ length: n }, () => 'word').join(' ')));

describe('a novel manuscript', () => {
	it('has a title page of its own, then pages numbered from 1 with a running head', async () => {
		const book = bookOf([section('chapter', 'The Quay', { body: words(80_400) })]);
		const { lines, document, xml, name, notices } = await make(book, { form: 'novel', ...who });
		expect(lines.slice(0, 6).map(textOf)).toEqual([
			'Wren B. Aldous',
			'12 Example Lane',
			'wren@example.com',
			'The Lamp Keepers',
			'by W. Aldous Jr.',
			'about 80,000 words'
		]);
		const [front, main] = all(document, 'w:sectPr');
		expect(all(front, 'w:headerReference')).toEqual([]);
		expect(all(main, 'w:headerReference')).toHaveLength(1);
		expect(all(main, 'w:pgNumType')[0].attrs['w:start']).toBe('1');
		expect(all(main, 'w:pgMar')[0].attrs).toMatchObject({ 'w:top': '1440', 'w:left': '1440' });
		expect(textOf(xml['word/header1.xml'])).toBe('Aldous / The Lamp Keepers /  PAGE 1');
		expect(name).toBe('The Lamp Keepers manuscript.docx');
		expect(notices).toEqual([]);
	});

	it('is 12 point serif, double spaced, every paragraph indented half an inch', async () => {
		const { xml } = await make(fullBook(), { form: 'novel', ...who });
		const styles = xml['word/styles.xml'];
		const defaults = all(styles, 'w:docDefaults')[0];
		expect(all(defaults, 'w:rFonts')[0].attrs['w:ascii']).toBe('Times New Roman');
		expect(all(defaults, 'w:sz')[0].attrs['w:val']).toBe('24');
		expect(all(defaults, 'w:spacing')[0].attrs['w:line']).toBe('480');
		const text = all(styles, 'w:style').find((s) => s.attrs['w:styleId'] === 'BodyText')!;
		expect(all(text, 'w:ind')[0].attrs['w:firstLine']).toBe('720');
	});

	it('starts each chapter a third down a new page, and shares a bare part’s page', async () => {
		const { lines, xml } = await make(fullBook(), { form: 'novel', ...who });
		const headings = lines.filter((l) => /^Heading[12]$/.test(styleOf(l) ?? ''));
		expect(headings.map((l) => [textOf(l), all(l, 'w:spacing')[0]?.attrs['w:before']])).toEqual([
			['Part OneLow Water', undefined],
			['Chapter OneThe Quay', '0'],
			['Chapter Two', undefined],
			['Part TwoHigh Water', undefined],
			['An Interlude', '0'],
			['Chapter ThreeThe Return', undefined]
		]);
		// The break is on an empty line, or the space above the heading would close up.
		const at = lines.indexOf(headings[2]);
		expect(all(lines[at - 1], 'w:pageBreakBefore')).toHaveLength(1);
		expect(textOf(lines[at - 1])).toBe('');
		const style = all(xml['word/styles.xml'], 'w:style').find(
			(s) => s.attrs['w:styleId'] === 'Heading1'
		)!;
		expect(all(style, 'w:spacing')[0].attrs['w:before']).toBe('3840');
	});

	it('leaves out matter, pictures, colors and links, marks breaks with # and closes with END', async () => {
		const { lines, document, notices } = await make(fullBook(), { form: 'novel', ...who });
		const text = lines.map(textOf);
		expect(text).not.toContain('For the watch.');
		expect(text.join('\n')).not.toMatch(/Copyright|Contents|bees/);
		expect(all(document, 'w:drawing').length + all(document, 'w:hyperlink').length).toBe(0);
		expect(all(document, 'w:shd')).toEqual([]);
		expect(text.filter((l) => l === '#')).toHaveLength(3);
		expect(text[text.length - 1]).toBe('END');
		expect(notices.find((n) => n.kind === 'left-out')).toMatchObject({ count: 2 });
	});

	it('says what is missing from it', async () => {
		const { notices } = await make(fullBook({ author: '' }), { form: 'novel' });
		expect(notices.filter((n) => n.kind === 'missing')).toHaveLength(2);
	});
});

describe('a short story manuscript', () => {
	it('starts on its first page, the word count across from the name', async () => {
		const book = bookOf([
			section('scene', 'a', { body: words(1507) }),
			section('scene', 'b', { body: everything() })
		]);
		const { lines, document } = await make(book, { form: 'story', ...who, endMark: '' });
		expect(textOf(lines[0])).toBe('Wren B. Aldousabout 1,600 words');
		expect(all(lines[0], 'w:tab').filter((x) => x.attrs['w:val'] === 'right')).toHaveLength(1);
		expect(lines.slice(1, 5).map(textOf)).toEqual([
			'12 Example Lane',
			'wren@example.com',
			'The Lamp Keepers',
			'by W. Aldous Jr.'
		]);
		expect(all(document, 'w:pageBreakBefore')).toEqual([]);
		const sections = all(document, 'w:sectPr');
		expect(sections).toHaveLength(1);
		// No running head on the first page.
		expect(all(sections[0], 'w:titlePg')).toHaveLength(1);
		expect(lines.map(textOf)).not.toContain('END');
	});
});

it('rounds the word count as editors expect', () => {
	expect(roundedWords(1507, 'story')).toBe(1500);
	expect(roundedWords(20_260, 'story')).toBe(20_500);
	expect(roundedWords(80_499, 'novel')).toBe(80_000);
	expect(roundedWords(430, 'novel')).toBe(400);
	expect(roundedWords(12, 'story')).toBe(100);
});

it('finds the last name in a byline', () => {
	expect(['Wren Aldous', 'W. Aldous, Jr.', 'Colette', '青木蓮', ''].map(surnameOf)).toEqual([
		'Aldous',
		'Aldous',
		'Colette',
		'青木蓮',
		''
	]);
});
