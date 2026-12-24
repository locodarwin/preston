import { expect, it } from 'vitest';
import { readHtml } from './html';
import { plain } from './nodes';

it.each([
	['<p>hello<b> world</b></p>', 'hello world'],
	['<p>hello <b>world</b> again</p>', 'hello world again'],
	['<p>hello <b> world</b></p>', 'hello world'],
	['<p>a<i> b </i> c</p>', 'a b c'],
	['<div>one<span> two</span><span><b> three</b></span></div>', 'one two three'],
	['<p>a<b> </b>b</p>', 'a b'],
	['<p> <b> a</b><br> <i> b</i> </p>', 'a|b'],
	['<div> <p> a </p> <span> b</span></div>', 'a|b'],
	['<p>see <code> x </code> y</p>', 'see  x y']
])('a saved page keeps the spaces between its words: %s', (html, words) => {
	const said = readHtml(html).blocks.flatMap((b) =>
		(b.content ?? []).map((n) => (n.type === 'hardBreak' ? '|' : plain(n))).concat('|')
	);
	expect(said.join('').replace(/\|$/, '')).toBe(words);
});
