import { describe, expect, it } from 'vitest';
import type { Book } from '../book/types';
import { ExportError, Notices } from './job';
import { readingOrder, readPieces, type OrderOptions } from './order';
import { body, bookOf, fullBook, p, section } from './testBook';

function lay(book: Book, options: OrderOptions = {}) {
	const notices = new Notices();
	return { ...readingOrder(book, options, notices), notices };
}
const names = (book: Book, options?: OrderOptions) => lay(book, options).items.map((i) => i.name);

describe('reading order', () => {
	it('lays a book flat, numbered, with its made pages in place', () => {
		const { items } = lay(fullBook());
		expect(items.map((i) => [i.place, i.kind, i.depth, i.name])).toEqual([
			['front', 'title-page', 0, 'Title Page'],
			['front', 'matter', 0, 'Copyright'],
			['front', 'matter', 0, 'Dedication'],
			['front', 'contents', 0, 'Contents'],
			['front', 'matter', 0, 'Foreword'],
			['body', 'part', 0, 'Part One: Low Water'],
			['body', 'chapter', 1, 'Chapter One: The Quay'],
			['body', 'chapter', 1, 'Chapter Two'],
			['body', 'part', 0, 'Part Two: High Water'],
			['body', 'chapter', 1, 'An Interlude'],
			['body', 'chapter', 1, 'Chapter Three: The Return'],
			['back', 'matter', 0, 'About Wren']
		]);
		// Pages that print with no heading over them.
		expect(items.slice(1, 3).map((i) => i.title)).toEqual(['', '']);
	});

	it('leaves out what is not included, with everything in it, and gives it no number', () => {
		const inside = section('scene', 'Inside', { body: body(p('x')) });
		const book = bookOf([
			section('chapter', 'One', { body: body(p('a')) }),
			section('chapter', 'Gone', { included: false, children: [inside] }),
			section('chapter', 'Two', { body: body(p('b')) })
		]);
		expect(names(book, { titlePage: false, contents: false })).toEqual([
			'Chapter One: One',
			'Chapter Two: Two'
		]);
		expect(() => lay(book, { sections: [inside.id] })).toThrow(ExportError);
	});

	it.each([
		[{ numbers: 'digits' }, 'Chapter 2: Two'],
		[{ numbers: 'digits', numberWords: false }, '2. Two'],
		[{ numbers: 'roman' }, 'Chapter II: Two'],
		[{ numbers: 'none' }, 'Two'],
		[{ titles: false }, 'Chapter Two']
	] as [OrderOptions, string][])('writes headings with %j', (options, name) => {
		const book = bookOf([section('chapter', 'One'), section('chapter', 'Two')]);
		expect(names(book, options).pop()).toBe(name);
	});

	it('keeps the title of a chapter with no number when titles are off', () => {
		const prologue = section('chapter', 'Before', { role: 'prologue' });
		expect(lay(bookOf([prologue]), { titles: false }).items.pop()!.title).toBe('Before');
	});

	it('exports a chosen chapter with its own number, under its part', () => {
		const book = fullBook();
		const chapter = book.sections[4].children[1];
		const only = { sections: [chapter.id], titlePage: false, contents: false };
		expect(names(book, only)).toEqual(['Part Two: High Water', 'Chapter Three: The Return']);
	});

	it('exports a chosen scene under its headings, without the words around it', () => {
		const scene = section('scene', 'B', { body: body(p('kept')) });
		const chapter = section('chapter', 'One', {
			body: body(p('not chosen')),
			children: [section('scene', 'A', { body: body(p('nor this')) }), scene]
		});
		const { items } = lay(bookOf([chapter]), { sections: [scene.id], contents: false });
		const pieces = [...readPieces(items[1], new Notices())];
		expect(pieces.map((piece) => [piece.where, piece.separated])).toEqual([['B', false]]);
		expect(items[1].name).toBe('Chapter One: One');
	});

	it('says so when a chosen section is set to be left out', () => {
		const a = section('chapter', 'A');
		const b = section('chapter', 'B', { included: false });
		const { notices } = lay(bookOf([a, b]), { sections: [a.id, b.id] });
		expect(notices.list()).toMatchObject([{ kind: 'left-out', where: 'B' }]);
	});

	it('drops front and back matter when told to, but not a prologue', () => {
		const book = bookOf([
			section('matter', 'Thanks', { role: 'acknowledgments' }),
			section('matter', 'Before', { role: 'prologue' }),
			section('chapter', 'One')
		]);
		expect(names(book, { matter: false, titlePage: false, contents: false })).toEqual([
			'Before',
			'Chapter One: One'
		]);
	});

	it('keeps scenes in order around a chapter inside a chapter, and names a book of scenes', () => {
		const say = (s: string) => section('scene', s, { body: body(p(s)) });
		const nested = section('chapter', 'Outer', {
			children: [say('a'), section('chapter', 'Inner', { children: [say('b')] }), say('c')]
		});
		const { items } = lay(bookOf([nested]), { titlePage: false, contents: false });
		expect(items.map((i) => [i.name, i.pieces.map((x) => x.where)])).toEqual([
			['Chapter One: Outer', ['Outer', 'a']],
			['Chapter Two: Inner', ['Inner', 'b']],
			['', ['c']]
		]);
		expect(names(bookOf([say('a'), say('b')]))).toEqual([
			'Title Page',
			'Contents',
			'The Lamp Keepers'
		]);
	});

	it('puts separators only between scenes with words, and none before a shown title', () => {
		const chapter = section('chapter', 'One', {
			children: [
				section('scene', 'a', { body: body(p('a')) }),
				section('scene', 'empty', { body: body(p()) }),
				section('scene', 'b', { body: body(p('b')) })
			]
		});
		const separated = (options: OrderOptions) =>
			[...readPieces(lay(bookOf([chapter]), options).items.pop()!, new Notices())].map(
				(x) => `${x.title}|${x.separated}`
			);
		expect(separated({})).toEqual(['|false', '|true']);
		expect(separated({ sceneTitles: true })).toEqual(['a|false', 'empty|false', 'b|false']);
	});

	it('speaks the language of the book, and says when it cannot', () => {
		const book = (language: string) => bookOf([section('chapter', 'X')], { language });
		expect(names(book('de'))).toEqual(['Title Page', 'Inhalt', 'Kapitel 1: X']);
		expect(names(book('ja')).pop()).toBe('第1章\u3000X');
		expect(lay(book('de')).notices.list()).toEqual([]);
		expect(lay(book('de'), { numbers: 'words' }).notices.list()).toHaveLength(1);
		const none = lay(book('not a language'));
		expect(none.language.tag).toBe('en');
		expect(none.notices.list()).toHaveLength(1);
	});

	it('refuses a book with nothing in it', () => {
		expect(() => lay(bookOf([]))).toThrow('There is nothing to export.');
	});
});
