import { describe, expect, it } from 'vitest';
import { inflate, readZip } from '../import/zip';
import { HEAD, p, WORD, wordFile } from './officeFixture';
import { safeWord, WORD_LIMITS } from './word';
import { safeValue, safeXml } from './wordXml';

const LEFT = () => ({ elements: 1_000, letters: 1_000_000, turns: 1_000 });
/** A body as it is written anew, without what is around it. */
const made = (body: string, limits = WORD_LIMITS) =>
	/<body>(.*)<\/body>/s.exec(
		safeXml(
			`${HEAD}<w:document ${WORD}><w:body>${body}</w:body></w:document>`,
			'document',
			LEFT(),
			limits
		).xml
	)![1];
const color = (v: string) => safeValue('color', 'val', v);

describe('a part of a Word file written anew', () => {
	it('keeps the text and how it looks', () => {
		const body =
			'<w:p><w:pPr><w:pStyle w:val="Heading1"/><w:jc w:val="center"/><w:ind w:left="720" w:hanging="-360"/></w:pPr>' +
			'<w:r><w:rPr><w:rFonts w:ascii="Times New Roman"/><w:color w:val="FF0000"/><w:sz w:val="28"/></w:rPr><w:t xml:space="preserve"> Ropes &amp; "knots" &lt;3 </w:t></w:r></w:p>';
		expect(made(body)).toBe(
			'<p><pPr><pStyle val="Heading1"></pStyle><jc val="center"></jc><ind left="720" hanging="-360"></ind></pPr>' +
				'<r><rPr><rFonts ascii="Times New Roman"></rFonts><color val="FF0000"></color><sz val="28"></sz></rPr><t> Ropes &amp; &quot;knots&quot; &lt;3 </t></r></p>'
		);
	});

	it('knows Word’s own elements by any prefix, and gives the others one', () => {
		const { xml } = safeXml(
			'<q:document xmlns:q="http://purl.oclc.org/ooxml/wordprocessingml/main" xmlns:o="urn:other"><q:p q:a="1"/><o:p/></q:document>',
			'document',
			LEFT(),
			WORD_LIMITS
		);
		expect(xml).toContain('<document xmlns=');
		expect(xml).toContain('<p a="1"></p><x:p></x:p></document>');
	});

	it('leaves out comments, instructions and what XML can’t hold', () => {
		expect(made('<!-- <w:p/> --><?a b?><w:p><w:r><w:t>a&#1;b&#xffff;c</w:t></w:r></w:p>')).toBe(
			'<p><r><t>abc</t></r></p>'
		);
	});

	it('refuses XML that is not whole', () => {
		for (const body of [
			'<w:p>',
			'</w:p>',
			'<w:p></w:r>',
			'<w:p/></w:body><w:body>text</w:body>x</w:p>'
		])
			expect(() => made(body), body).toThrow('unreadable');
	});

	it('refuses a paragraph that a browser would take too long to lay out', () => {
		const few = { ...WORD_LIMITS, paragraph: 100 };
		expect(made(p('a'.repeat(100)).repeat(5), few)).toBeTruthy();
		expect(() => made(`<w:p>${'<w:r><w:t>abc</w:t></w:r>'.repeat(34)}</w:p>`, few)).toThrow(
			'large'
		);
		// By any prefix: docx-preview looks at none.
		expect(() => made(p('a'.repeat(101)).replaceAll('w:p>', 'v:p>'), few)).toThrow('large');
	});

	it('refuses text whose direction changes more often than a browser lays out in time', () => {
		const few = { ...WORD_LIMITS, turns: 3 };
		const mixed = 'boat \u05d0\u05d1, \u05d2 1 ';
		expect(made(p(mixed.repeat(3)).repeat(5), few)).toBeTruthy();
		expect(() => made(p(mixed.repeat(4)), few)).toThrow('large');
		expect(() => made(p('a\u200e'.repeat(4)), few)).toThrow('large');
		expect(() => made(`<w:p>${'<w:r><w:rPr><w:rtl/></w:rPr></w:r>'.repeat(4)}</w:p>`, few)).toThrow(
			'large'
		);
		const all = { ...LEFT(), turns: 14 };
		expect(() =>
			safeXml(`<w:body>${p(mixed.repeat(3)).repeat(5)}</w:body>`, 'document', all, few)
		).toThrow('large');
	});

	it('keeps only so many marks of a paragraph that turn a stretch of it', () => {
		expect(made(p('\u202ea\u2066'.repeat(200)))).toContain(`${'\u202ea\u2066'.repeat(10)}aa`);
	});

	it('puts a place to break in a word that goes on and on, and in no other', () => {
		const plain = (xml: string) => xml.replaceAll('\u200b', '');
		const long = made(p('a1\u05d0'.repeat(500)));
		expect(Math.max(...long.split('\u200b').map((x) => x.length))).toBeLessThan(400);
		expect(plain(long)).toBe(`<p><r><t>${'a1\u05d0'.repeat(500)}</t></r></p>`);
		expect(made(`<w:p>${'<w:r><w:t>abc</w:t></w:r>'.repeat(200)}</w:p>`)).toContain('\u200b');
		for (const text of ['The harbor was quiet. '.repeat(100), '海港安静船只停泊。'.repeat(100)])
			expect(made(p(text))).not.toContain('\u200b');
		expect(made(`<w:p>${'<w:r><w:t>ab cd</w:t></w:r>'.repeat(200)}</w:p>`)).not.toContain('\u200b');
	});

	it('leaves out what an element has beyond any that Word writes', () => {
		const many = Array.from({ length: 500 }, (_, i) => `a${i}="1"`).join(' ');
		expect(made(`<w:p ${many}/>`).match(/="/g)!.length).toBeLessThan(70);
	});
});

describe('an attribute', () => {
	it('has a color only as Word writes one', () => {
		expect(['FF0000', '#ff0000', 'auto', 'darkYellow'].map(color)).toEqual([
			'FF0000',
			'ff0000',
			'auto',
			'darkYellow'
		]);
		for (const v of ['red;x:y', 'red} a{', 'url(x)', 'rgb(1,2,3)', 'ff00001', 'var(--a)', ''])
			expect(color(v), v).toBeNull();
		expect(safeValue('shd', 'fill', 'url(https://example.test/a)')).toBeNull();
		expect(safeValue('shape', 'fillcolor', '#4472c4 [3204]', true)).toBe('#4472c4');
		expect(safeValue('shape', 'fillcolor', 'url(#a)', true)).toBeNull();
	});

	it('has no length beyond Word’s own', () => {
		expect(safeValue('sz', 'val', '19998')).toBe('1000');
		expect(safeValue('ind', 'left', '-999999999')).toBe('-31680');
		expect(safeValue('spacing', 'line', '9999999pt')).toBe('2000pt');
		expect(safeValue('cols', 'num', '4000')).toBe('8');
		expect(safeValue('gridSpan', 'val', '9999')).toBe('63');
	});

	it('says what it says in any language, where it is none of these', () => {
		expect(safeValue('aliases', 'val', 'Заголовок; a')).toBe('Заголовок_ a');
	});

	it('names a style or a font with nothing that could end a rule', () => {
		expect(safeValue('style', 'styleId', 'a} b{c:url(d)')).toBe('a_ b_c_url_d_');
		expect(safeValue('rFonts', 'ascii', `Arial', x; y`)).toBe('Arial x y');
		expect(safeValue('lvlText', 'val', '%1.";x:\\"')).toBe('%1.;x:');
	});

	it('puts an older drawing somewhere on its page, and says no more of its style', () => {
		expect(
			safeValue(
				'shape',
				'style',
				'position:absolute;margin-left:9999999pt;width:12.5pt;height:2in;z-index:9;background:url(a);left:calc(1px)',
				true
			)
		).toBe('position:absolute;margin-left:2000pt;width:12.5pt;height:2in');
		expect(safeValue('shape', 'style', 'position:fixed;width:9pt', true)).toBe('width:9pt');
		expect(safeValue('p', 'style', 'width:9pt')).toBeNull();
	});
});

it('writes every part of a file anew', async () => {
	const bad = 'red} .docx{background:url(https://example.test/a)';
	const out = await safeWord(
		wordFile(
			`<w:p><w:r><w:rPr><w:color w:val="${bad}"/></w:rPr><w:t>a</w:t></w:r></w:p>`,
			[
				['s', 'styles', 's.xml'],
				['t', 'theme', 't.xml'],
				['h', 'header', 'h.xml']
			],
			{
				'word/s.xml': `<w:styles ${WORD}><w:style w:styleId="${bad}"><w:rPr><w:color w:val="${bad}"/></w:rPr></w:style></w:styles>`,
				'word/t.xml': `<a:theme ${WORD}><a:srgbClr val="${bad}"/><a:latin typeface="${bad}"/></a:theme>`,
				'word/h.xml': `<w:hdr ${WORD}><w:shd w:fill="${bad}"/></w:hdr>`
			}
		)
	);
	const parts = [...readZip(out)].filter(([name]) => /^word\/\w+\.xml$/.test(name));
	expect(parts).toHaveLength(4);
	for (const [name, entry] of parts)
		expect(new TextDecoder().decode(await inflate(out, entry, 1 << 20)), name).not.toMatch(
			/[{}]|url\(|https:\/\/example/
		);
});
