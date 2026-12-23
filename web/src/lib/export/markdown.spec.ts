import { MarkdownManager } from '@tiptap/markdown';
import { describe, expect, it } from 'vitest';
import type { JSONContent } from '@tiptap/core';
import { docExtensions } from '../docs/extensions';
import { canonical, normalize } from '../docs/vectors';
import { exportMarkdown, frontMatter } from './markdown';
import {
	body,
	bookOf,
	DATE,
	everything,
	fullBook,
	h,
	HOSTILE,
	link,
	p,
	section,
	t,
	unzipText
} from './testBook';

const manager = new MarkdownManager({ extensions: docExtensions() });
const same = (doc: JSONContent) => canonical(normalize(doc));
/** A file's words, without the lines at its top. */
const words = (file: string) => file.replace(/^---\n[^]*?\n---\n\n?/, '');

describe('a folder of Markdown', () => {
	it('has a file to each section in reading order, and its pictures', async () => {
		const { bytes, name, notices } = await exportMarkdown(fullBook(), {
			layout: 'folder',
			date: DATE
		});
		expect(name).toBe('The Lamp Keepers.zip');
		expect(notices).toEqual([]);
		expect(Object.keys(await unzipText(bytes))).toEqual([
			'book.md',
			'01 Copyright.md',
			'02 Dedication.md',
			'03 Foreword.md',
			'04 Low Water/00 Low Water.md',
			'04 Low Water/01 The Quay/00 The Quay.md',
			'04 Low Water/01 The Quay/01 Nine o\u2019clock.md',
			'04 Low Water/01 The Quay/02 Ten o\u2019clock.md',
			'04 Low Water/02 Untitled chapter.md',
			'05 High Water/00 High Water.md',
			'05 High Water/01 An Interlude.md',
			'05 High Water/02 The Return.md',
			'06 About Wren.md',
			'images/picture-001.png',
			'images/picture-002.png',
			'images/cover.png'
		]);
	});

	it('reads back as what was written, every node and mark', async () => {
		const files = await unzipText(
			(await exportMarkdown(fullBook(), { layout: 'folder', date: DATE })).bytes,
			/Nine/
		);
		const [file] = Object.values(files);
		expect(file.startsWith('---\ntitle: "Nine o\u2019clock"\nkind: "scene"\n---\n')).toBe(true);
		const back = manager.parse(words(file));
		// Only the pictures' addresses differ: they are files in the folder now.
		const placed = JSON.stringify(everything())
			.replace('/pic/lamp', '../../images/picture-001.png')
			.replace('/pic/mark', '../../images/picture-002.png');
		expect(same(back)).toBe(same(JSON.parse(placed)));
	});

	it('gives hostile words back as words', async () => {
		const sections = HOSTILE.map((s) => section('scene', s, { body: body(p(s)) }));
		const { bytes } = await exportMarkdown(bookOf(sections), { layout: 'folder', date: DATE });
		const files = Object.entries(await unzipText(bytes)).filter(([n]) => n !== 'book.md');
		expect(files).toHaveLength(HOSTILE.length);
		for (const [name, text] of files) {
			expect(name).toMatch(/^\d\d [^/\\:*?"<>|]+\.md$/);
			expect(words(text)).not.toMatch(/<(script|img)/);
		}
	});

	it.each([
		'1986. It was a hard year.',
		'1) x',
		'# 4',
		'- a dash first',
		'+ a plus',
		'---',
		'--',
		'> said',
		'over\n- a line',
		'over\n===',
		'#hashtag -5 1.5'
	])('reads %j back as a paragraph', async (words_) => {
		const { bytes } = await exportMarkdown(
			bookOf([section('scene', 'A', { body: body(p(words_)) })]),
			{ layout: 'folder', date: DATE }
		);
		const back = manager.parse(words((await unzipText(bytes))['01 A.md']));
		expect(same(back)).toBe(same(body(p(words_))));
	});

	it('does not turn a paragraph set in with a tab into code', async () => {
		const scene = section('scene', 'A', { body: body(p('\tShe left.'), p('     And came back.')) });
		const { bytes } = await exportMarkdown(bookOf([scene]), { layout: 'folder', date: DATE });
		expect(words((await unzipText(bytes))['01 A.md'])).toBe('She left.\n\nAnd came back.\n');
	});

	it('keeps links in the app, and drops unsafe ones', async () => {
		const scene = section('scene', 'A', {
			body: body(p(t('a', link('/pages?page=1')), ' ', t('b', link('javascript:x'))))
		});
		const { bytes } = await exportMarkdown(bookOf([scene]), { layout: 'folder', date: DATE });
		expect(words((await unzipText(bytes))['01 A.md'])).toBe('[a](/pages?page=1) b\n');
	});
});

describe('one Markdown file', () => {
	it('has the book’s details, headings for its parts and rules between its scenes', async () => {
		const scene = (text: string) => section('scene', text, { body: body(p(text)) });
		const book = bookOf(
			[
				section('part', 'Low Water', {
					children: [
						section('chapter', 'The Quay', { children: [scene('First.'), scene('Second.')] }),
						section('chapter', '*Stars*', { body: body(h(1, 'Within'), p('Words.')) })
					]
				})
			],
			{ description: 'a: "b"\n---' }
		);
		const { bytes, name, notices } = await exportMarkdown(book, { date: DATE });
		expect(name).toBe('The Lamp Keepers.md');
		expect(new TextDecoder().decode(bytes)).toBe(`---
title: "The Lamp Keepers"
author: "Wren Aldous"
language: "en-US"
description: "a: \\"b\\"\\n---"
---

# Part One: Low Water

## Chapter One: The Quay

First.

---

Second.

## Chapter Two: \\*Stars\\*

### Within

Words.
`);
		expect(notices.map((n) => n.message)).toEqual(['A heading was moved down a level or more.']);
	});

	it('says that pictures were left out, and keeps their words', async () => {
		const { bytes, notices } = await exportMarkdown(fullBook(), { date: DATE });
		expect(new TextDecoder().decode(bytes)).toContain('A brass lamp');
		expect(notices.find((n) => n.kind === 'left-out')).toMatchObject({ count: 2 });
	});
});

it('quotes every value at the top of a file', () => {
	expect(frontMatter({ a: 'x\u2028y\u0085', b: '', c: undefined, d: false, e: '#1: [x]' })).toBe(
		'---\na: "x\\u2028y\\u0085"\nd: false\ne: "#1: [x]"\n---\n'
	);
});
