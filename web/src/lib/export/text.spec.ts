import { describe, expect, it } from 'vitest';
import {
	cleanText,
	countWords,
	directionOf,
	directionRuns,
	escapeAttr,
	escapeXml,
	readLanguage
} from './text';

describe('text for a file', () => {
	it('loses what XML forbids and nothing else', () => {
		expect(cleanText('a\u0000b\u000bc\u001bd\ufffee')).toBe('abcde');
		expect(cleanText('x\ud83dy\udc00z')).toBe('xyz');
		expect(cleanText('tab\there\r\nnext\rlast 😀 \u00a0é')).toBe(
			'tab\there\nnext\nlast 😀 \u00a0é'
		);
		expect(cleanText(12)).toBe('');
	});

	it('is escaped for tags and for quotes', () => {
		expect(escapeXml('<b> & "q"')).toBe('&lt;b&gt; &amp; "q"');
		expect(escapeAttr('a"b\'c<\nd')).toBe('a&quot;b&#39;c&lt;&#10;d');
	});
});

describe('direction', () => {
	it('is that of the first letter', () => {
		expect(directionOf('12, שלום abc')).toBe('rtl');
		expect(directionOf('"abc שלום')).toBe('ltr');
		expect(directionOf('12.')).toBeNull();
	});

	it('cuts text where it changes, and loses none of it', () => {
		const text = 'قال Harbor 12 وسكت.';
		const runs = directionRuns(text, 'rtl');
		expect(runs.map((r) => r.text).join('')).toBe(text);
		expect(runs).toEqual([
			{ text: 'قال ', direction: 'rtl' },
			{ text: 'Harbor', direction: 'ltr' },
			{ text: ' 12 وسكت.', direction: 'rtl' }
		]);
		// Points above the letters stay with them.
		expect(directionRuns('שָׁלוֹם', 'ltr')).toEqual([{ text: 'שָׁלוֹם', direction: 'rtl' }]);
	});
});

describe('a language tag', () => {
	it('gives a direction and a region', () => {
		expect(readLanguage('ar')).toMatchObject({ tag: 'ar', direction: 'rtl', regional: 'ar-EG' });
		expect(readLanguage('en-us')).toMatchObject({ tag: 'en-US', direction: 'ltr', region: 'US' });
		expect(readLanguage('zh-TW')).toMatchObject({ script: 'Hant' });
	});
	it('is refused when it is not one', () => {
		for (const bad of ['', 'x"><script>', 'english language', null])
			expect(readLanguage(bad)).toBeNull();
	});
});

it('counts words as an editor would', () => {
	expect(countWords("It's a well-worn quay\u2014dark, at 9.")).toBe(7);
	expect(countWords('* * *')).toBe(0);
	expect(countWords('港は静か ok')).toBe(5);
	expect(countWords('كان البحر هادئا')).toBe(3);
});
