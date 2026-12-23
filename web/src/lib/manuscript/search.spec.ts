import { describe, expect, it } from 'vitest';
import { compile, fill, matches, replacements, snippet, type Query } from './search';

const re = (text: string, more: Partial<Query> = {}) => {
	const c = compile({ text, matchCase: false, wholeWord: false, pattern: false, ...more });
	if (!c || 'error' in c) throw new Error('not compiled');
	return c.re;
};
const found = (line: string, text: string, more?: Partial<Query>) =>
	matches(line, re(text, more)).map((r) => line.slice(r.from, r.to));

describe('finding words', () => {
	it('takes what is typed as it is', () => {
		expect(found('a.b a+b', 'a.b')).toEqual(['a.b']);
		expect(found('(x) [y]', '(x) [y]')).toEqual(['(x) [y]']);
	});
	it('minds case and whole words when asked', () => {
		expect(found('Maren maren', 'maren')).toHaveLength(2);
		expect(found('Maren maren', 'maren', { matchCase: true })).toEqual(['maren']);
		expect(found('art part art, éart arté', 'art', { wholeWord: true })).toHaveLength(2);
	});
	it('finds curly quotes by straight ones', () => {
		expect(found('“It’s,” she said', '"it\'s')).toEqual(['“It’s']);
	});
	it('says why a pattern cannot be read, and finds nothing for nothing', () => {
		const c = compile({ text: '(a', matchCase: false, wholeWord: false, pattern: true });
		expect(c && 'error' in c && c.error).toMatch(/^This pattern can't be read: .+\.$/);
		expect(compile({ text: '', matchCase: false, wholeWord: false, pattern: true })).toBeNull();
		expect(found('abc', 'x*', { pattern: true })).toEqual([]);
	});
	it('fills in a replacement', () => {
		const p = re('(\\w+) (?<last>\\w+)', { pattern: true });
		expect(replacements('ab cd', p, '$<last>, $1 $& $$ $3')).toEqual(['cd, ab ab cd $ $3']);
		expect(fill('$12', ['x', 'y'] as unknown as RegExpMatchArray)).toBe('y2');
	});
	it('shows some of the line on each side, cut between words', () => {
		const line = `${'before '.repeat(20)}HERE${' after'.repeat(20)}`;
		const s = snippet(line, { from: 140, to: 144 }, 20);
		expect(s).toEqual({ before: '…before before ', match: 'HERE', after: ' after after after…' });
	});
});
