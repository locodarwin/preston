// Word files this app made itself: they come back as the book they were.
import { describe, expect, it } from 'vitest';
import type { Book, BookSection, ImportedBook, SectionRole } from '../book/types';
import { exportBook, type ExportOptions } from '../export';
import { body, bookOf, DATE, fullBook, h, node, p, png, section, unzip } from '../export/testBook';
import { MARK_KINDS, markName, printOf, readMark, type WordMark } from '../export/wordMarks';
import { checkBook } from './checking';
import { readDocx } from './docx';
import { splitManuscript } from './manuscript';
import { zip } from './zipFixture';

type Edit = (xml: string) => string;
async function back(
	book: Book,
	options: object = {},
	edit?: Edit,
	format: 'docx' | 'manuscript' = 'docx'
): Promise<ImportedBook> {
	let { bytes } = await exportBook(book, format, {
		date: DATE,
		...options
	} as ExportOptions['docx'] & ExportOptions['manuscript']);
	if (edit) {
		const files = Object.fromEntries(await unzip(bytes));
		const was = new TextDecoder().decode(files['word/document.xml']);
		const now = edit(was);
		if (now === was) throw new Error('The edit changed nothing.');
		files['word/document.xml'] = new TextEncoder().encode(now);
		bytes = zip(files);
	}
	const out = splitManuscript(await readDocx(bytes));
	checkBook(out);
	return out;
}

const words = (s: BookSection) =>
	[...JSON.stringify(s.body).matchAll(/"text":"([^"]*)"/g)].map((m) => m[1]).join('|');
/** A section on a line: what it is, its title and its words, under what it is in. */
const outline = (list: BookSection[], deep = ''): string[] =>
	list.flatMap((s) => [
		`${deep}${s.kind}${s.role && ` ${s.role}`}${s.numbered ? ' #' : ''} "${s.title}" ${words(s)}`,
		...outline(s.children, `${deep}  `)
	]);
const plain = { numbered: false };

const novel = () =>
	bookOf([
		section('matter', '', { role: 'dedication', body: body(p('For the watch.')) }),
		section('matter', '', { role: 'foreword', body: body(p('A word before.')) }),
		section('chapter', 'Before', {
			...plain,
			role: 'prologue',
			body: body(p('It was quiet.'), h(1, 'A log'), p('Calm.'))
		}),
		section('part', 'Low Water', {
			body: body(p('A line under a part.')),
			children: [
				section('chapter', 'Chapter 9: a name like a number', {
					body: body(p('Its own words.')),
					children: [
						section('scene', '', {
							...plain,
							body: body(
								p('One.'),
								h(1, 'A letter'),
								p('Dear Wren,'),
								node('horizontalRule', null),
								p('W.')
							)
						}),
						section('scene', '', { ...plain, body: body(p('Two.')) })
					]
				}),
				section('chapter', '', { body: body(p('No title.')) }),
				section('chapter', 'A Pause', { ...plain, role: 'interlude', body: body(p('Rest.')) })
			]
		}),
		section('part', '', { children: [section('chapter', 'Last', { body: body(p('End.')) })] }),
		section('chapter', '', { ...plain, role: 'epilogue', body: body(p('Later.')) }),
		section('chapter', '', { ...plain, body: body(p('No heading at all.')) }),
		section('matter', 'About Wren', { role: 'about-author', body: body(p('Wren keeps bees.')) })
	]);
/** The same, as it comes back: a page with no heading is called what it is. */
const NOVEL = outline(novel().sections).map((s) =>
	s.replace('dedication ""', 'dedication "Dedication"')
);

describe('a Word file this app made', () => {
	it('comes back as the book it was', async () => {
		const made = await back(novel());
		expect(outline(made.sections)).toEqual(NOVEL);
		expect(NOVEL).toContain('chapter prologue "Before" It was quiet.|A log|Calm.');
		// The line drawn in a scene is still one, and the letter's heading at its level.
		const scene = made.sections[3].children[0].children[0];
		expect(scene.body.content!.map((n) => [n.type, n.attrs?.level])).toEqual([
			['paragraph', undefined],
			['heading', 1],
			['paragraph', undefined],
			['horizontalRule', undefined],
			['paragraph', undefined]
		]);
		expect(made.notices.map((n) => n.message).join()).not.toContain('Page breaks');
	});

	it('does so from a manuscript too, without the pages made for it', async () => {
		for (const form of ['novel', 'story']) {
			const made = await back(
				novel(),
				{ form, matter: true, name: 'Wren B. Aldous', contact: '1 Quay Street' },
				undefined,
				'manuscript'
			);
			expect(outline(made.sections)).toEqual(NOVEL);
			expect(made.title).toBe(novel().title);
			expect(made.notices).toContainEqual({
				kind: 'left-out',
				where: '',
				message: 'Pages the book makes by itself, such as its title page, were left out.',
				count: 1
			});
		}
	});

	it('does so whatever its headings say, in any language', async () => {
		for (const options of [
			{ numbers: 'none' },
			{ numbers: 'roman', numberWords: false },
			{ separator: '' }
		])
			expect(outline((await back(novel(), options)).sections)).toEqual(NOVEL);
		for (const language of ['ja', 'ar', 'de', 'fr'])
			expect(outline((await back({ ...novel(), language })).sections)).toEqual(NOVEL);
		expect(outline((await back(fullBook(), { sceneTitles: true })).sections).join('\n')).toMatch(
			/scene "Nine o\u2019clock"[^]*scene "Ten o\u2019clock"[^]*matter about-author "About Wren"/
		);
	});

	it('does so for any book', async () => {
		let seed = 7;
		const pick = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
		let n = 0;
		const text = () => ({ body: body(p(`Words ${++n}.`)) });
		const title = () =>
			['', 'The Quay', 'Part Two', 'Chapter 4', 'Prologue', '3', '* * *'][pick(7)];
		const scenes = () =>
			Array.from({ length: pick(4) }, () => section('scene', '', { ...plain, ...text() }));
		const chapter = () => {
			const role = (['', '', '', 'prologue', 'interlude'] as SectionRole[])[pick(5)];
			return section('chapter', role ? 'The Tide' : title(), {
				numbered: !role && pick(4) > 0,
				role,
				...(pick(2) ? text() : {}),
				children: scenes()
			});
		};
		const some = (): BookSection => {
			const k = pick(8);
			if (k < 2)
				return section('part', title(), {
					numbered: pick(3) > 0,
					children: Array.from({ length: pick(4) }, chapter)
				});
			if (k === 2) return section('matter', 'A Note', { ...plain, role: 'other', ...text() });
			if (k === 3) return section('scene', '', { ...plain, ...text() });
			return chapter();
		};
		for (let i = 0; i < 150; i++) {
			const book = bookOf(Array.from({ length: 1 + pick(7) }, some), { title: 'A Book' });
			if (!n) continue;
			const made = await back(book).catch((err: Error) => {
				// A book of headings alone has nothing to bring back.
				if (/no text/.test(err.message)) return null;
				throw err;
			});
			if (made) expect(outline(made.sections), `book ${i}`).toEqual(outline(book.sections));
		}
	});
});

describe('one edited since', () => {
	it('by a program that moves its bookmarks out of paragraphs, or to the end of the one before', async () => {
		const inside =
			/(<w:p>(?:<w:pPr>(?:(?!<\/w:pPr>).)*<\/w:pPr>)?)((?:<w:bookmarkStart [^>]*t\d\d_\d+"\/><w:bookmarkEnd [^>]*\/>)+)/g;
		for (const to of ['$2$1', '<w:p><w:r><w:t>A line.</w:t></w:r>$2</w:p>$1']) {
			const made = await back(novel(), {}, (xml) => xml.replace(inside, to));
			// The lines put on the page made here are somebody's, so it came in.
			const own = made.sections.filter((s) => s.role === 'title-page');
			expect(own.map(words).join().includes('A line.')).toBe(to !== '$2$1');
			made.sections = made.sections.filter((s) => s.role !== 'title-page');
			expect(outline(made.sections).map((s) => s.replaceAll(/\|?A line\.\|?/g, ''))).toEqual(NOVEL);
		}
	});

	it('keeps what was written', async () => {
		const made = await back(novel(), {}, (xml) =>
			xml
				.replaceAll('>Before<', '>Long Before<')
				// A heading that had no title of its own has one now.
				.replace(
					'>Foreword</w:t></w:r><w:bookmarkStart',
					'>Foreword by a Friend</w:t></w:r><w:bookmarkStart'
				)
				// A new chapter, typed with Word's own heading style.
				.replace(
					/<w:p>(?:(?!<w:p>).)*>No title\.<.*?<\/w:p>/,
					'$&<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Chapter Three: New</w:t></w:r></w:p><w:p><w:r><w:t>Brand new.</w:t></w:r></w:p>'
				)
		);
		const lines = outline(made.sections);
		expect(lines).toContain('chapter prologue "Long Before" It was quiet.|A log|Calm.');
		expect(lines).toContain('matter foreword "Foreword by a Friend" A word before.');
		expect(lines).toContain('  chapter # "New" Brand new.');
		expect(lines).toHaveLength(NOVEL.length + 1);
	});

	const LEFT_OUT = 'Pages the book makes by itself, such as its title page, were left out.';
	const BROUGHT =
		'This page was made by the export and has been changed since, so it was brought in too.';
	const said = (made: ImportedBook, message: string) =>
		made.notices.filter((n) => n.message === message).reduce((n, x) => n + x.count, 0);
	const typed = (s: string) => `<w:p><w:r><w:t>${s}</w:t></w:r></w:p>`;
	/** Types a paragraph before or after the one that says this. */
	const beside = (says: string, add: string, after = true): Edit => {
		const one = new RegExp(`<w:p>(?:(?!<w:p>).)*>${says}<.*?</w:p>`);
		return (xml) => xml.replace(one, after ? `$&${add}` : `${add}$&`);
	};
	const cover = { name: 'cover.png', mime: 'image/png', bytes: png(60, 90) };

	it('brings in a title page somebody has written on, whole', async () => {
		const edits: [Edit, string][] = [
			[beside('Wren Aldous', typed('For my sister, at last.')), 'For my sister, at last.'],
			[beside('The Lamp Keepers', typed('A first draft.'), false), 'A first draft.'],
			[(x) => x.replace('>Wren Aldous<', '>Wren Aldous, with Tam Orr<'), 'with Tam Orr'],
			// The same words again are somebody's too.
			[beside('Wren Aldous', typed('Wren Aldous')), 'Wren Aldous|Wren Aldous']
		];
		for (const [edit, what] of edits) {
			const made = await back(novel(), {}, edit);
			const [page, ...rest] = made.sections;
			expect([page.kind, page.role, page.title]).toEqual(['matter', 'title-page', 'Title page']);
			expect(words(page)).toContain(what);
			expect(words(page)).toContain('The Lamp Keepers');
			expect(outline(rest)).toEqual(NOVEL);
			expect(said(made, BROUGHT)).toBe(1);
			expect(said(made, LEFT_OUT)).toBe(0);
		}
	});

	it('leaves out a page that says only what the export wrote, or less of it', async () => {
		for (const edit of [
			undefined,
			(x: string) => x.replace(/<w:p>(?:(?!<w:p>).)*>Wren Aldous<.*?<\/w:p>/, ''),
			// Saved again by a program with spaces of its own.
			(x: string) => x.replace('>The Lamp Keepers<', '> The  Lamp\u00a0Keepers <')
		]) {
			const made = await back(novel(), {}, edit);
			expect(outline(made.sections)).toEqual(NOVEL);
			expect([said(made, LEFT_OUT), said(made, BROUGHT)]).toEqual([1, 0]);
		}
	});

	it('knows its own cover, and brings in one with anything beside it', async () => {
		const book = { ...novel(), cover };
		const same = await back(book, { cover: true });
		expect(outline(same.sections)).toEqual(NOVEL);
		expect(said(same, LEFT_OUT)).toBe(2);
		const note = await back(book, { cover: true }, (xml) =>
			xml.replace(/<w:p>(?:(?!<w:p>).)*<w:drawing>.*?<\/w:p>/, `$&${typed('Use the blue one.')}`)
		);
		expect(note.sections[0].title).toBe('Cover');
		expect(JSON.stringify(note.sections[0].body)).toContain('"type":"image"');
		expect(note.files).toHaveLength(1);
		expect(words(note.sections[0])).toBe('Use the blue one.');
		expect(outline(note.sections.slice(1))).toEqual(NOVEL);
		expect([said(note, LEFT_OUT), said(note, BROUGHT)]).toEqual([1, 1]);
	});

	it('does the same for the first page of a manuscript', async () => {
		for (const form of ['novel', 'story']) {
			const options = { form, matter: true, name: 'Wren B. Aldous', contact: '1 Quay Street' };
			for (const [edit, what] of [
				[beside('1 Quay Street', typed('Agent: Tam Orr')), 'Agent: Tam Orr'],
				[(x: string) => x.replace(/>about [\d,]+ words</, '>about 90,000 words<'), '90,000'],
				[beside('by Wren Aldous', typed('A sequel.')), 'A sequel.']
			] as [Edit, string][]) {
				const made = await back(novel(), options, edit, 'manuscript');
				expect(words(made.sections[0])).toContain(what);
				expect(words(made.sections[0])).toContain('1 Quay Street');
				expect(made.sections[0].kind).toBe('matter');
				expect(outline(made.sections.slice(1))).toEqual(NOVEL);
				expect(said(made, BROUGHT)).toBe(1);
			}
			const end = await back(
				novel(),
				options,
				(x) => x.replace('>END<', '>To be continued<'),
				'manuscript'
			);
			expect(words(end.sections.at(-1)!)).toBe('Wren keeps bees.|To be continued');
		}
	});

	it("puts words written on the book's own empty title page there", async () => {
		const book = bookOf([
			section('matter', 'Title', { role: 'title-page' }),
			section('chapter', 'One', { body: body(p('Text.')) })
		]);
		const same = await back(book);
		expect(outline(same.sections)).toEqual([
			'matter title-page "Title page" ',
			'chapter # "One" Text.'
		]);
		const made = await back(book, {}, beside('Wren Aldous', typed('Second edition')));
		expect(made.sections).toHaveLength(2);
		expect(words(made.sections[0])).toContain('Second edition');
	});

	it('keeps what is written on a table of contents, and a chapter begun on a page made here', async () => {
		const toc = (add: string, style: string) =>
			`<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr><w:r><w:t>${add}</w:t></w:r></w:p>`;
		for (const [says, style] of [
			['End.', 'TOC1'],
			['See also the map.', 'TOC1'],
			['See also the map.', 'BodyText']
		]) {
			const made = await back(novel(), {}, beside('Part Two', toc(says, style)));
			const page = made.sections.find((s) => s.title === 'Contents')!;
			expect(words(page)).toBe(says);
			expect(outline(made.sections.filter((s) => s !== page))).toEqual(NOVEL);
		}
		const begun = await back(
			novel(),
			{},
			beside(
				'Wren Aldous',
				'<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>First of All</w:t></w:r></w:p>' +
					typed('It began.')
			)
		);
		expect(outline(begun.sections)[0]).toBe('chapter "First of All" It began.');
	});

	it('is cut like any other when it is told to be', async () => {
		const { bytes } = await exportBook(novel(), 'docx', { date: DATE });
		const m = await readDocx(bytes);
		expect(m.suggested.asWritten).toBe(true);
		const made = splitManuscript(m, { ...m.suggested, asWritten: false, part: null, chapter: 1 });
		checkBook(made);
		expect(made.sections.some((s) => s.kind === 'part')).toBe(false);
		// Every word is there either way.
		for (const s of ['Its own words.', 'No heading at all.', 'Wren keeps bees.'])
			expect(JSON.stringify(made.sections)).toContain(s);
	});

	it('never loses words to a mark in the wrong place', async () => {
		const { bytes } = await exportBook(novel(), 'docx', { date: DATE });
		const files = Object.fromEntries(await unzip(bytes));
		const xml = new TextDecoder().decode(files['word/document.xml']);
		const names = [...xml.matchAll(/_Preston_\w+/g)].map((m) => m[0]);
		let seed = 11;
		const pick = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
		// 'made' is left be: what stands on a page made here is meant to go.
		const swap = names.filter((s) => !s.includes('_made_'));
		for (let i = 0; i < 60; i++) {
			const now = xml.replace(/_Preston_(?!made)\w+/g, () => swap[pick(swap.length)]);
			files['word/document.xml'] = new TextEncoder().encode(now);
			const made = splitManuscript(await readDocx(zip(files)));
			checkBook(made);
			const all = JSON.stringify(made.sections);
			for (const s of [
				'It was quiet.',
				'Dear Wren,',
				'Two.',
				'No title.',
				'Rest.',
				'Later.',
				'bees'
			])
				expect(all).toContain(s);
		}
	});
});

describe('what a bookmark says', () => {
	it('reads back, in a name short enough for Word', () => {
		const roles: SectionRole[] = ['', 'title-page', 'acknowledgments', 'about-author', 'other'];
		for (const kind of MARK_KINDS)
			for (const role of roles) {
				// What these say takes the place of a role.
				const print = kind === 'line' || kind === 'end' ? printOf(role) : undefined;
				const mark: WordMark = {
					kind,
					role: print ? '' : role,
					numbered: true,
					headed: false,
					depth: 1,
					base: 2,
					...(print ? { print } : {})
				};
				const name = markName(mark, 99_999);
				expect(name.length).toBeLessThanOrEqual(40);
				expect(name).toMatch(/^\w+$/);
				expect(readMark(name)).toEqual(mark);
				expect(readMark(name.toUpperCase())).toEqual(mark);
			}
		for (const other of ['_Toc00000001', '_Preston_', '_Preston_nothing__uh00_1', ''])
			expect(readMark(other)).toBeNull();
	});
});
