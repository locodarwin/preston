// Word files made to be as slow to draw as a file can be, for the browser tests: each goes
// for one thing that takes a browser long. Some get past the limits, and must then be quick;
// the rest must be refused.
import { drawing, HEAD, p, WORD, wordFile, type Rel } from './officeFixture';

const run = (text: string, look = '') =>
	`<w:r>${look ? `<w:rPr>${look}</w:rPr>` : ''}<w:t>${text}</w:t></w:r>`;
const sized = (sz: number) => `<w:sz w:val="${sz}"/>`;
const page = (more = '', w = 12_240, h = 15_840) =>
	`<w:sectPr><w:pgSz w:w="${w}" w:h="${h}"/>${more}</w:sectPr>`;
const quoted = (v: string) =>
	v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const words = 'The harbor was quiet and the boats lay still. ';

/** A file whose default style has this for a color: once, it was put into the CSS as it was. */
const colored = (css: string, body: string) =>
	wordFile(body, [['s', 'styles', 's.xml']], {
		'word/s.xml': `${HEAD}<w:styles ${WORD}><w:style w:type="paragraph" w:default="1" w:styleId="a"><w:rPr><w:color w:val="${quoted(css)}"/></w:rPr></w:style></w:styles>`
	});
const styled = (style: string, body: string, list: Rel[] = [], parts = {}) =>
	wordFile(body, [['s', 'styles', 's.xml'], ...list], {
		'word/s.xml': `${HEAD}<w:styles ${WORD}>${style}</w:styles>`,
		...parts
	});
const listed = (levels: string, body: string) =>
	wordFile(body, [['n', 'numbering', 'n.xml']], {
		'word/n.xml': `${HEAD}<w:numbering ${WORD}><w:abstractNum w:abstractNumId="1">${levels}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>`
	});

const table = (deep: number, wide: number): string =>
	`<w:tbl><w:tblGrid><w:gridCol w:w="100"/></w:tblGrid><w:tr>${`<w:tc>${deep ? table(deep - 1, wide) : p('ab cd')}</w:tc>`.repeat(wide)}</w:tr></w:tbl>`;
/** A table of cells that are as narrow as they can be. */
const narrow = (wide: number, inner: string) =>
	`<w:tbl><w:tblPr><w:tblW w:w="1" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="1"/>'.repeat(wide)}</w:tblGrid><w:tr>${`<w:tc><w:tcPr><w:tcW w:w="1" w:type="dxa"/></w:tcPr>${inner}</w:tc>`.repeat(wide)}</w:tr></w:tbl>`;
const boxed = (inner: string, look = '') =>
	`<w:r>${look}<w:pict><v:shape style="width:90pt;height:9pt" fillcolor="yellow"><v:textbox><w:txbxContent>${inner}</w:txbxContent></v:textbox></v:shape></w:pict></w:r>`;
const shape = (n: number) =>
	`<w:r><w:pict><v:rect style="position:absolute;left:${n % 90}pt;top:${n % 70}pt;width:9pt;height:9pt" fillcolor="red" strokecolor="black"/></w:pict></w:r>`;
const many = (n: number, one: (i: number) => string) =>
	Array.from({ length: n }, (_, i) => one(i)).join('');

export const slowWord: Record<string, () => Uint8Array> = {
	// CSS in a color.
	Counter: () =>
		colored(
			`red} .docx p{counter-increment:${many(3_000, (i) => `k${i} `)}} .docx p:before{content:${many(300, (i) => `counters(k${i},".") `)}} a{`,
			p('a').repeat(15_000)
		),
	Shadow: () =>
		colored(
			`red} .docx p,.docx span{box-shadow:${Array(200).fill('0 0 900px red').join()};filter:blur(300px)} a{`,
			p('a').repeat(15_000)
		),
	Has: () =>
		colored(
			'red} .docx p:has(~ p ~ p ~ p ~ i){color:blue} .docx :has(~ * ~ * > i){color:red} a{',
			p('a').repeat(19_000)
		),
	BigFont: () =>
		colored(
			'red} .docx span{font-size:9999px;-webkit-text-stroke:50px red;text-shadow:0 0 900px red} a{',
			p('W'.repeat(60_000))
		),
	// Much of what is left out.
	Comments: () => wordFile(p('here') + '<!---->'.repeat(2_500_000)),
	Attributes: () => wordFile(`<w:p ${many(1_000_000, (i) => `a${i}="" `)}/>${p('here')}`),
	// Letters.
	Bidi: () => wordFile(p('\u202e\u2066a\u05d0'.repeat(450_000))),
	BidiParagraphs: () => wordFile(p('\u202e\u2066a\u05d0'.repeat(200)).repeat(2_200)),
	BidiFull: () =>
		wordFile(p(`${'\u202e\u2066a\u05d0'.repeat(100)}${'a\u05d0 1'.repeat(24_000)}`).repeat(10)),
	// Text whose direction changes, as often as it may.
	Turns: () => wordFile(p('a\u05d0 1'.repeat(499)).repeat(100)),
	TurnsWithin: () => wordFile(p('\u202e\u2066'.repeat(10) + 'a\u05d0 1'.repeat(499)).repeat(100)),
	TurnsLong: () => wordFile(p(('a1'.repeat(99) + '\u05d0').repeat(499)).repeat(10)),
	TurnsShort: () => wordFile(p('a\u05d0 1'.repeat(3)).repeat(16_000)),
	TurnsTooMany: () => wordFile(p('a\u05d0 1'.repeat(24_000)).repeat(10)),
	Marks: () => wordFile(p('a' + '\u0301'.repeat(99_000)).repeat(10)),
	OneWord: () => wordFile(p('a'.repeat(99_000)).repeat(10)),
	Words: () => wordFile(p(words.repeat(2_100)).repeat(10)),
	Han: () => wordFile(p('海港安静船只停泊。'.repeat(11_000)).repeat(10)),
	Joined: () => wordFile(p('👩\u200d👩\u200d👧\u200d👦'.repeat(9_000)).repeat(10)),
	Arabic: () => wordFile(p('السلام'.repeat(16_000)).repeat(10)),
	Hyphens: () =>
		wordFile(
			p('incomprehensibilities '.repeat(4_500), '').repeat(10) + page('<w:cols w:num="3"/>')
		),
	Large: () =>
		wordFile(
			p(words.repeat(2_100))
				.replace('<w:r>', `<w:r><w:rPr>${sized(19_998)}</w:rPr>`)
				.repeat(10)
		),
	LargeRuns: () =>
		wordFile(
			`<w:p>${run('Wide words', `${sized(1_000)}<w:shd w:fill="ff0000"/><w:u w:val="wave"/>`).repeat(9_000)}</w:p>`.repeat(
				3
			)
		),
	Waves: () =>
		wordFile(
			`<w:p>${run(words, '<w:u w:val="wave"/><w:b/><w:strike/>').repeat(2_000)}</w:p>`.repeat(10)
		),
	Runs: () =>
		wordFile(
			`<w:p>${run('a', `<w:b/><w:i/><w:color w:val="ff0000"/>${sized(30)}<w:u w:val="single"/>`).repeat(24_000)}</w:p>`
		),
	RunsTurned: () =>
		wordFile(`<w:p>${(run('\u05d0b ', '<w:rtl/>') + run('a\u05d0')).repeat(12_000)}</w:p>`),
	Superscripts: () =>
		wordFile(
			`<w:p>${run('a', `<w:vertAlign w:val="superscript"/>${sized(200)}`).repeat(12_000)}</w:p>`
		),
	// Little room for much text.
	NarrowPage: () => wordFile(p('a'.repeat(99_000)).repeat(10) + page('', 1, 1)),
	NarrowWords: () =>
		wordFile(p('ab '.repeat(33_000)).repeat(10) + page('<w:pgMar w:left="6000" w:right="6200"/>')),
	NarrowAll: () =>
		wordFile(
			p('a'.repeat(99_000), '<w:pPr><w:ind w:left="30000" w:right="30000"/></w:pPr>').repeat(10) +
				page('<w:cols w:num="8" w:space="31680"/><w:pgMar w:left="31680" w:right="31680"/>', 1, 1)
		),
	NarrowColumns: () =>
		wordFile(p('a'.repeat(99_000)).repeat(10) + page('<w:cols w:num="8" w:space="31680"/>')),
	NarrowCells: () => wordFile(narrow(1, p('a'.repeat(99_000))).repeat(10)),
	NarrowCellsWords: () => wordFile(narrow(1, p('a b '.repeat(24_000))).repeat(10)),
	NarrowCellsMany: () => wordFile(narrow(50, p('a'.repeat(1_000))).repeat(19)),
	NarrowIndents: () =>
		wordFile(
			narrow(1, p('a'.repeat(99_000), '<w:pPr><w:ind w:left="900" w:right="900"/></w:pPr>')).repeat(
				10
			)
		),
	NarrowBoxes: () =>
		wordFile(
			`<w:p>${boxed(p('a'.repeat(99_000))).replace('width:90pt', 'width:1pt')}</w:p>`.repeat(10)
		),
	NarrowBeside: () =>
		wordFile(
			`<w:tbl><w:tblPr><w:tblpPr w:tblpX="1" w:tblpY="1" w:leftFromText="1"/><w:tblW w:w="12220" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="12220"/></w:tblGrid>${`<w:tr><w:trPr><w:trHeight w:val="31680" w:hRule="exact"/></w:trPr><w:tc>${p('b')}</w:tc></w:tr>`.repeat(9_000)}</w:tbl>` +
				p('a b '.repeat(24_000)).repeat(10) +
				page()
		),
	NarrowCellsShort: () => wordFile(narrow(1, p('a b c d e f g h '.repeat(4)).repeat(15_000))),
	NarrowHead: () =>
		wordFile(
			p('a') + page('<w:headerReference w:type="default" r:id="h"/>', 1, 1),
			[['h', 'header', 'h.xml']],
			{ 'word/h.xml': `${HEAD}<w:hdr ${WORD}>${p('a'.repeat(99_000)).repeat(10)}</w:hdr>` }
		),
	NarrowNotes: () =>
		wordFile(
			`<w:p>${many(10, (i) => `<w:r><w:footnoteReference w:id="${i + 1}"/></w:r>`)}</w:p>${page('', 1, 1)}`,
			[['f', 'footnotes', 'f.xml']],
			{
				'word/f.xml': `${HEAD}<w:footnotes ${WORD}>${many(10, (i) => `<w:footnote w:id="${i + 1}">${p('a'.repeat(99_000))}</w:footnote>`)}</w:footnotes>`
			}
		),
	Indented: () =>
		wordFile(
			p('a'.repeat(99_000), '<w:pPr><w:ind w:left="30000" w:right="30000"/></w:pPr>').repeat(10)
		),
	Columns: () =>
		wordFile(p('ab '.repeat(3_000)).repeat(110) + page('<w:cols w:num="45" w:space="1"/>')),
	ColumnsMany: () =>
		wordFile(p('harbor').repeat(18_000) + page('<w:cols w:num="45" w:space="31680"/>')),
	ColumnsTables: () => wordFile(table(20, 1).repeat(400) + page('<w:cols w:num="3" w:space="1"/>')),
	// What stands beside, over or in something else.
	Floats: () =>
		wordFile(
			'<w:p><w:pPr><w:framePr w:w="100"/></w:pPr><w:r><w:t>ab</w:t></w:r></w:p>'.repeat(18_000)
		),
	FloatsRagged: () =>
		wordFile(
			many(
				18_000,
				(i) =>
					`<w:p><w:pPr><w:framePr w:w="${1 + (i % 97)}"/></w:pPr>${run('a', sized(2 + (i % 90)))}</w:p>`
			) + p('ab '.repeat(30_000)).repeat(10)
		),
	FloatTables: () =>
		wordFile(
			`<w:tbl><w:tblPr><w:tblpPr w:tblpX="1"/></w:tblPr><w:tblGrid/><w:tr><w:tc>${p('ab')}</w:tc></w:tr></w:tbl>`.repeat(
				9_000
			)
		),
	Boxes: () => wordFile(`<w:p>${boxed(p('ab')).repeat(5_000)}</w:p>`),
	Shapes: () => wordFile(`<w:p>${many(18_000, shape)}</w:p>`),
	ShapesApart: () => wordFile(many(9_000, (i) => `<w:p>${shape(i)}</w:p>`)),
	BoxesNested: () => {
		const nest = (n: number): string =>
			n
				? `<w:p>${boxed(nest(n - 1), '<w:rPr><w:vertAlign w:val="superscript"/></w:rPr>')}</w:p>`
				: p('a');
		return wordFile(nest(14));
	},
	TablesDeep: () => wordFile(table(22, 1).repeat(100)),
	TablesTwo: () => wordFile(table(10, 2).repeat(3)),
	TablesThree: () => wordFile(table(7, 3)),
	TableWide: () =>
		wordFile(
			`<w:tbl><w:tblGrid/>${`<w:tr>${`<w:tc>${p('ab')}</w:tc>`.repeat(60)}</w:tr>`.repeat(230)}</w:tbl>`
		),
	TableSpans: () =>
		wordFile(
			`<w:tbl><w:tblGrid/>${many(4_000, (i) => `<w:tr><w:tc><w:tcPr><w:gridSpan w:val="${1 + (i % 63)}"/></w:tcPr>${p('ab')}</w:tc><w:tc><w:tcPr><w:gridSpan w:val="${63 - (i % 63)}"/></w:tcPr>${p('cd')}</w:tc></w:tr>`)}</w:tbl>`
		),
	TableText: () =>
		wordFile(
			`<w:tbl><w:tblGrid/>${`<w:tr>${`<w:tc>${p(words.repeat(10))}</w:tc>`.repeat(20)}</w:tr>`.repeat(100)}</w:tbl>`
		),
	Borders: () =>
		wordFile(
			p(
				'a',
				'<w:pPr><w:pBdr><w:top w:val="dotted" w:sz="2" w:color="ff0000"/><w:left w:val="dashed" w:sz="2"/><w:bottom w:val="double" w:sz="96"/><w:right w:val="dotted" w:sz="2"/></w:pBdr></w:pPr>'
			).repeat(18_000)
		),
	Pages: () => wordFile('<w:p><w:r><w:br w:type="page"/></w:r></w:p>'.repeat(12_000)),
	Heads: () =>
		wordFile(
			'<w:p><w:r><w:br w:type="page"/></w:r></w:p>'.repeat(400) +
				page('<w:headerReference w:type="default" r:id="h"/>'),
			[['h', 'header', 'h.xml']],
			{ 'word/h.xml': `${HEAD}<w:hdr ${WORD}>${p('Top').repeat(5_000)}</w:hdr>` }
		),
	HeadsText: () =>
		wordFile(
			'<w:p><w:r><w:br w:type="page"/></w:r></w:p>'.repeat(9_000) +
				page('<w:headerReference w:type="default" r:id="h"/>'),
			[['h', 'header', 'h.xml']],
			{ 'word/h.xml': `${HEAD}<w:hdr ${WORD}>${p(words.repeat(2_000))}</w:hdr>` }
		),
	Notes: () =>
		wordFile(
			`<w:p>${many(10_000, () => '<w:r><w:footnoteReference w:id="1"/></w:r>')}</w:p>`,
			[['f', 'footnotes', 'f.xml']],
			{
				'word/f.xml': `${HEAD}<w:footnotes ${WORD}><w:footnote w:id="1">${p(words.repeat(2_000))}</w:footnote></w:footnotes>`
			}
		),
	Tabs: () =>
		wordFile(
			`<w:p><w:pPr><w:tabs>${many(60, (i) => `<w:tab w:val="center" w:pos="${i * 100}" w:leader="dot"/>`)}</w:tabs></w:pPr>${'<w:r><w:tab/><w:t>a</w:t></w:r>'.repeat(60)}</w:p>`.repeat(
				200
			)
		),
	Math: () =>
		wordFile(
			`<w:p><m:oMath xmlns:m="m">${'<m:f><m:num><m:r><m:t>1</m:t></m:r></m:num><m:den>'.repeat(20)}<m:r><m:t>2</m:t></m:r>${'</m:den></m:f>'.repeat(20)}</m:oMath></w:p>`.repeat(
				450
			)
		),
	MathDeep: () =>
		wordFile(
			`<w:p><m:oMath xmlns:m="m">${'<m:rad><m:e>'.repeat(40)}<m:r><m:t>2</m:t></m:r>${'</m:e></m:rad>'.repeat(40)}</m:oMath></w:p>`.repeat(
				300
			)
		),
	// Styles and lists.
	Styles: () =>
		styled(
			many(
				900,
				(i) =>
					`<w:style w:type="paragraph" w:styleId="s${i}">${i ? `<w:basedOn w:val="s${i - 1}"/>` : ''}<w:pPr><w:spacing w:before="${i % 9}"/></w:pPr><w:rPr>${sized(10 + (i % 9))}</w:rPr></w:style>`
			),
			p('a', '<w:pPr><w:pStyle w:val="s800"/></w:pPr>').repeat(15_000)
		),
	StylesTable: () =>
		styled(
			many(
				600,
				(i) =>
					`<w:style w:type="table" w:styleId="t${i}">${['firstRow', 'lastRow', 'band1Horz', 'band2Vert'].map((t) => `<w:tblStylePr w:type="${t}"><w:pPr><w:jc w:val="right"/></w:pPr><w:rPr><w:b/></w:rPr><w:tcPr><w:shd w:fill="ff0000"/></w:tcPr></w:tblStylePr>`).join('')}</w:style>`
			),
			`<w:tbl><w:tblPr><w:tblStyle w:val="t5"/><w:tblLook w:val="04A0"/></w:tblPr><w:tblGrid/>${`<w:tr>${`<w:tc>${p('ab')}</w:tc>`.repeat(60)}</w:tr>`.repeat(230)}</w:tbl>`
		),
	Lists: () =>
		listed(
			many(
				9,
				(i) =>
					`<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="lowerRoman"/><w:lvlText w:val="%1.%2.%3.%4.%5.%6.%7.%8.%9.%1.%2.%3.%4.%5.%6.%7.%8.%9."/></w:lvl>`
			),
			many(18_000, (i) =>
				p('a', `<w:pPr><w:numPr><w:ilvl w:val="${i % 9}"/><w:numId w:val="1"/></w:numPr></w:pPr>`)
			)
		),
	Pictures: () =>
		wordFile(`<w:p>${drawing('i').repeat(9_000)}</w:p>`, [['i', 'image', 'i.svg']], {
			'word/i.svg': '<svg/>'
		})
};
