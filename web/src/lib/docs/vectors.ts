// The test vectors that hold the server's reading and writing of live
// documents (server/internal/ydoc) to the editor's own: Markdown as Tiptap
// reads it, documents to write as Markdown, and Yjs updates as y-tiptap
// writes them, with what each comes to. Built here from the editor's own
// code; `npx tsx scripts/doc-vectors.ts` writes shared/doc-vectors.json,
// and docVectors.spec.ts fails when the editor's answers change. Only tests
// and the script import this, so none of it reaches the app's bundle.
import { getSchema, type JSONContent } from '@tiptap/core';
import { EditorState } from '@tiptap/pm/state';
import type { Node as PMNode } from '@tiptap/pm/model';
import {
	initProseMirrorDoc,
	updateYFragment,
	yXmlFragmentToProsemirrorJSON,
	ySyncPluginKey
} from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import { docExtensions } from './extensions';
import { markdownReader } from './ownMarkdown';

export const FRAGMENT = 'default';
const extensions = docExtensions();
export const schema = getSchema(extensions);
const markdown = markdownReader(extensions);

/** Every node's and mark's attributes with their defaults, as the server needs them. */
export function schemaDefaults() {
	const pick = (
		types: Record<string, { spec: { attrs?: Record<string, { default?: unknown }> } }>
	) =>
		Object.fromEntries(
			Object.entries(types)
				.sort(([a], [b]) => (a < b ? -1 : 1))
				.map(([name, t]) => [
					name,
					Object.fromEntries(
						Object.entries(t.spec.attrs ?? {})
							.sort(([a], [b]) => (a < b ? -1 : 1))
							.map(([k, v]) => [k, v.default ?? null])
					)
				])
		);
	return {
		nodes: pick(schema.nodes as never),
		marks: pick(schema.marks as never)
	};
}

export const parseMarkdown = (md: string): JSONContent => markdown.parse(md);
export const writeMarkdown = (doc: JSONContent): string => markdown.serialize(doc);

// Markdown people write by hand, or that other tools send through the API.
const HAND: [string, string][] = [
	['paragraph', 'Plain paragraph.'],
	['two paragraphs', 'Para one\n\nPara two'],
	['soft break', 'Line one\nline two'],
	['hard break with spaces', 'Hard  \nbreak'],
	['hard break with backslash', 'Hard\\\nbreak'],
	['headings', '# One\n\n## Two\n\n### Three\n\n#### Four\n\n##### Five\n\n###### Six'],
	['setext headings', 'Title\n=====\n\nSub\n---'],
	['marks', '**bold** *italic* ~~strike~~ `code` [link](https://example.com)'],
	['underscore marks', '__bold__ and _italic_'],
	['nested marks', '***bold italic*** and **bold `code` inside**'],
	['link with title', '[docs](https://example.com/docs "The docs")'],
	['bullet list', '- one\n- two\n- three'],
	['star and plus bullets', '* one\n* two\n\n+ three'],
	['nested list', '- one\n- two\n  - nested\n  - again\n- three'],
	['ordered list', '1. first\n2. second\n3. third'],
	['ordered from three', '3. three\n4. four'],
	['ordered with parens', '1) first\n2) second'],
	// Paragraphs, not lists: Markdown numbers its lists by digits alone.
	['paragraph beginning No.', 'No. She would not.'],
	[
		'paragraphs beginning with titles and initials',
		'Mr. Vale came.\n\nDr. No laughed.\n\nI. Compton wrote it.\n\nJ) is a letter.'
	],
	['paragraph beginning with a Roman numeral', 'IV. The gate\n\nxii) the coast'],
	['paragraph beginning with two letters', 'ok. then\n\nSt. Ives was far.'],
	[
		'paragraphs beginning with short words and a dot',
		'e.g. the tide\n\nvs. the wind\n\nA. A. Milne wrote it.\n\nM. Dupont came.\n\nC. difficile'
	],
	['code whose fence is set in by spaces', 'Tide\n\n  ```js\n  const boats = 2;\n  ```\n\nOut'],
	['code of no words, set in', 'Tide\n\n ```\n ```\n\n   ~~~ts\n    deep\n   ~~~'],
	['No. after a list', '1. one\n2. two\n\nNo. She would not.'],
	['Mr. on the next line of an item', '1. one\nMr. Vale\n2. two'],
	['No. inside an item', '1. one\n\n   No. She would not.\n2. two'],
	['No. in a bullet, a quote and a box', '- No. Never.\n\n> Mr. Vale\n\n> [!NOTE]\n> I. Compton'],
	['code in a numbered item', '1. ```\n   code\n   ```\n2. > quoted'],
	['an empty bullet with a list under it', '-\n  - inner\n- after'],
	['an empty number with a list under it', '1.\n   - inner\n2. after'],
	['an empty bullet with a numbered list under it', '-\n  1. inner\n- after'],
	['an empty bullet with a checklist under it', '-\n  - [x] inner\n- after'],
	[
		'a list in an item that begins with an empty number, with a list under it',
		'- one\n  1. &nbsp;\n     - inner\n  2. after\n- two'
	],
	['a list in an item that begins with an empty bullet', '- one\n  - &nbsp;\n  - after\n- two'],
	['a list in an item with one empty bullet', '- one\n  - &nbsp;\n- two'],
	['a list in an item that begins with an empty number', '- one\n  1. &nbsp;\n  2. after\n- two'],
	['an empty number with a list below a blank line', '1.\n\n   - inner\n\nafter'],
	['a bullet that begins with a bullet', '- - inner\n- after'],
	['a bullet that begins with a table', '- | a | b |\n  | --- | --- |\n  | c | d |\n- after'],
	['a bullet that begins with a box', '- > [!NOTE]\n  > inner\n- after'],
	[
		'entities escaped by hand',
		String.raw`One \&nbsp; two \&lt;b> \&amp; \&#35; and &lt; &amp;lt; \\&lt; **\&lt;**`
	],
	['marks in a numbered item', '1. a **bold** word and `code`\n2. [x] done'],
	['loose list', '- one\n\n  more of one\n- two'],
	['list in a quote', '> - in quote\n>\n> after'],
	['quote', '> quote line\n> more'],
	['an empty quote', '>\n\nafter'],
	[
		'an empty quote alone in columns, a fold and a box',
		'<!-- preston:columns -->\n\n>\n\n<!-- preston:column -->\n\nb\n\n<!-- preston:end -->\n\n<details>\n<summary>T</summary>\n\n>\n\n</details>\n\n> [!NOTE]\n> >'
	],
	['a divider in an item after an empty number', '1. \n2. Harbor\n\n   ---\n3. Fish\n\nafter'],
	[
		'a table whose markers hold text outside its cells stays text',
		'<!-- preston:table -->\n\nwords\n\n<!-- preston:row -->\n\n<!-- preston:cell -->\n\na\n\n<!-- preston:table-end -->'
	],
	[
		'a table of markers without its end stays text',
		'<!-- preston:table -->\n\n<!-- preston:row -->\n\nwords'
	],
	[
		'line breaks in a table cell',
		'| h |\n| --- |\n| a<br>b <BR/> **c<br />d**<br><br>`e<br>` &lt;br> |'
	],
	['nested quote', '> outer\n>\n> > inner'],
	['code block', '```js\nconst a = 1;\nconsole.log(a);\n```'],
	['code block without a language', '```\nplain\n  indented\n```'],
	// Only the first word of the info string, and only a plain name, is a language.
	['code block with words after its language', '```js title="a.js" confetti\nx\n```'],
	['code block with no plain language', '```x}{y\nx\n```'],
	[
		'diagram',
		'```mermaid\nflowchart LR\n  accTitle: Request flow\n  A[Request] --> B{Approved?}\n  B -- Yes --> C[Start work]\n```'
	],
	['indented code', '    indented code\n    more'],
	['rule', 'above\n\n---\n\nbelow'],
	['escapes', 'Escapes: \\*not bold\\* and \\_not italic\\_ and \\# not a heading'],
	['entities', 'Fish &amp; chips &lt;3 &copy;'],
	['inline html marks', '<u>under</u> <em>em</em> <strong>strong</strong> <s>gone</s>'],
	['angle brackets', 'a < b > c'],
	['unicode', 'café — “quotes” 😀'],
	['brackets and pipes', 'a | b [c] (d) {e} !f'],
	['empty', ''],
	['only spaces', '   '],
	['trailing newline', 'text\n'],
	['three newlines between', 'a\n\n\nb'],
	['six newlines between', 'a\n\n\n\n\n\nb'],
	['blank lines before a list', 'a\n\n\n\n- b'],
	['code in a list', '- item\n\n  ```\n  code\n  ```'],
	['code block in python', '```python\nprint("hi")\n```'],
	// An item begins with a paragraph, and holds blocks alone.
	['words under a checklist in a list', '- a\n  - [ ] b\n\n  **c** d\n- e'],
	['words over a line of dashes in a list', '- Harbor\n  ---\n  Nets\n- two\n  lines\n  ---'],
	['words over a line of dashes in a numbered list', '1. Harbor\n2. Nets\n   ---\n\n   Rope'],
	['words over a line of equals signs in a list', '- Harbor\n  ===\n- Nets'],
	[
		'words over and under a divider in a list',
		'- Harbor\n\n  ---\n\n  Nets\n\n1. One\n   ***\n   Two'
	],
	['heading in a list', '- # Harbor\n- ## #1 Nets\n  Rope\n\n1. ### One\n2. #'],
	[
		'list items that begin with other blocks',
		'- > Quote\n- ```\n  code\n  ```\n\n1. > Quote\n2. ***'
	],
	['box in a list', '- Harbor\n\n  > [!TIP]\n  > Mind the tide\n\n  Nets\n- Fish'],
	[
		'tabs in lists',
		'- a\tb\n  c\td\n\n  e\tf\n  - g\th\n\n1. a\tb\n   c\td\n2.\te\tf\n\n> - a\tb\n\n- [ ] a\tb\n  - c\td'
	],
	['tabs in code in a list', '- a\n\n  ```\n  x:\n  \ty\tz\n  ```\n- `a\tb`'],
	['tabs in code in a list in a list', '- a\n  1. b\n\n     ```\n     \ty\n     \t\tz\n     ```'],
	['tabs in code in a checklist', '- [ ] a\n\n  ```\n  x:\n  \ty\tz\n  ```\n- [x] b'],
	[
		'tabs in code in a checklist in a list',
		'- [ ] a\n  - [x] b\n\n    ```\n    \ty\n    \t\tz\n    ```\n- [ ] c'
	],
	['a numbered checkbox and a tab', '1. [ ]\tnot a task'],
	['words that spell an empty line in a checklist', '- [ ] &amp;nbsp;\n- [x] &nbsp;'],
	[
		'words that spell an empty line in a table',
		'| &amp;nbsp; | b |\n| --- | --- |\n| x<br><br>&amp;nbsp;<br><br>&nbsp;<br><br>y | &nbsp; |'
	],
	['checklist', '- [ ] buy milk\n- [x] call Dana'],
	['nested checklist', '- [ ] a\n  - [x] b\n- [ ] c'],
	['checklist mixed with bullets', '- [ ] a\n- b\n- [x] c'],
	['checklist with an empty item', '- [ ] a\n- [ ]'],
	['numbered checkbox stays text', '1. [ ] not a task'],
	['table', '| Item | Qty |\n| --- | ---: |\n| Milk | 2 |\n| **Eggs** | 12 |'],
	['aligned table', '| l | c | r |\n|:--|:-:|--:|\n| 1 | 2 | 3 |'],
	['table with an escaped pipe and an empty cell', '| a | b |\n| --- | --- |\n| x \\| y |  |'],
	['table without outer pipes', 'a | b\n--- | ---\n1 | 2'],
	['table with code', '| code |\n| --- |\n| `x` |'],
	['table with only a header', '| only |\n| --- |'],
	['image', '![A seedling](/files/a.png "Spring")'],
	['image in text', 'Before ![alt](/a.png) after'],
	['image in a link', '[![i](/a.png)](https://example.com)'],
	['image in bold', '**bold ![i](/x.png) more**'],
	['image alt with escapes', '![a \\[b\\] \\\\ c \\*d](/e.png)'],
	['note box', '> [!NOTE]\n> Read this first.'],
	['tip box with a list', '> [!TIP]\n> One\n>\n> - two'],
	['empty warning box', '> [!WARNING]'],
	['lowercase box', '> [!caution]\n> Mind the step.'],
	['important box', '> [!IMPORTANT]\n> **Bold** words'],
	['box marker with a title is a quote', '> [!NOTE] title\n> body'],
	['quote then box', '> quote\n\n> [!TIP]\n> x'],
	// The formatting beyond Markdown (formatting.ts).
	[
		'highlight',
		'A <mark data-color="green">green</mark> word and <mark data-color="yellow">**bold** one</mark>'
	],
	['highlight without its closing tag stays text', 'An <mark data-color="blue">open tag'],
	['highlight in an unknown color stays text', '<mark data-color="teal">x</mark>'],
	[
		'highlight in red, orange and purple',
		'<mark data-color="red">r</mark>, <mark data-color="orange">o</mark> and <mark data-color="purple">p</mark>'
	],
	[
		'font and size',
		'<span data-font="source-serif" data-size="large">Grandma</span> and <span data-size="huge">big</span> <span data-font="jetbrains-mono">mono</span>'
	],
	['an unknown font stays text', '<span data-font="comic">x</span>'],
	['highlight in bold', '**a <mark data-color="pink">b</mark> c**'],
	[
		'columns',
		'<!-- preston:columns -->\n\n**Sun**\n\n- a\n- b\n\n<!-- preston:column -->\n\n**Shade**\n\n<!-- preston:end -->'
	],
	[
		'wide left columns',
		'<!-- preston:columns 2:1 -->\n\nleft\n\n<!-- preston:column -->\n\nright\n\n<!-- preston:end -->'
	],
	[
		'three columns',
		'<!-- preston:columns -->\n\na\n\n<!-- preston:column -->\n\nb\n\n<!-- preston:column -->\n\nc\n\n<!-- preston:end -->'
	],
	[
		'four columns',
		'<!-- preston:columns -->\n\na\n\n<!-- preston:column -->\n\nb\n\n<!-- preston:column -->\n\nc\n\n<!-- preston:column -->\n\nd\n\n<!-- preston:end -->'
	],
	[
		'a layout for another count is the usual one',
		'<!-- preston:columns 1:1:1 -->\n\na\n\n<!-- preston:column -->\n\nb\n\n<!-- preston:end -->'
	],
	['columns without an end stay text', '<!-- preston:columns -->\n\nleft'],
	['one column stays text', '<!-- preston:columns -->\n\nonly\n\n<!-- preston:end -->'],
	[
		'columns in columns',
		'<!-- preston:columns -->\n\n<!-- preston:columns -->\n\na\n\n<!-- preston:column -->\n\nb\n\n<!-- preston:end -->\n\n<!-- preston:column -->\n\nc\n\n<!-- preston:end -->'
	],
	['a columns marker in code stays code', '```\n<!-- preston:columns -->\n```'],
	[
		'code with a marker inside columns',
		'<!-- preston:columns -->\n\n```\n<!-- preston:end -->\n```\n\n<!-- preston:column -->\n\nb\n\n<!-- preston:end -->'
	],
	[
		'columns with blank lines inside',
		'<!-- preston:columns -->\n\n\n\nleft\n\n\n\nmore\n\n<!-- preston:column -->\n\nright\n\n<!-- preston:end -->'
	],
	[
		'columns without blank lines',
		'<!-- preston:columns -->\nleft\n<!-- preston:column -->\nright\n<!-- preston:end -->'
	],
	[
		'an empty column',
		'<!-- preston:columns -->\n\n<!-- preston:column -->\n\nb\n\n<!-- preston:end -->'
	],
	[
		'columns in a box',
		'> [!NOTE]\n> <!-- preston:columns -->\n>\n> a\n>\n> <!-- preston:column -->\n>\n> b\n>\n> <!-- preston:end -->'
	],
	['fold', '<details>\n<summary>Soil mix</summary>\n\nA third compost.\n\n- sand\n\n</details>'],
	[
		'open fold',
		'<details open>\n<summary>Mistakes &amp; lessons</summary>\n\nToo close.\n\n</details>'
	],
	[
		'folds in folds',
		'<details>\n<summary>Out</summary>\n\n<details>\n<summary>In</summary>\n\nx\n\n</details>\n\ny\n\n</details>'
	],
	[
		'a fold with nothing after its title but a line stays text',
		'<details>\n<summary>T</summary>\nbody\n\n</details>'
	],
	['a fold without its end stays text', '<details>\n<summary>T</summary>\n\nbody'],
	['a fold with an empty title', '<details>\n<summary></summary>\n\nx\n\n</details>'],
	['a fold whose end runs into text', '<details>\n<summary>T</summary>\n\nx\n\n</details>\nafter'],
	[
		'drawing',
		'<!-- preston:drawing 7f3a91c2-6a0e-4d1b-9c55-2e8b7d10f4aa -->\n![Request flow](/api/v1/notebooks/0a1b2c3d-1111-4222-8333-444455556666/attachments/9f8e7d6c-1111-4222-8333-444455556666/file)'
	],
	[
		'drawing at half the width',
		'<!-- preston:drawing 7f3a91c2-6a0e-4d1b-9c55-2e8b7d10f4aa 50 -->\n![Request flow](/api/v1/notebooks/0a1b2c3d-1111-4222-8333-444455556666/attachments/9f8e7d6c-1111-4222-8333-444455556666/file)\n\nAfter it.'
	],
	[
		'drawing with no picture yet',
		'<!-- preston:drawing 7f3a91c2-6a0e-4d1b-9c55-2e8b7d10f4aa -->\n\nAfter it.'
	],
	[
		'drawing with escapes in its name',
		'<!-- preston:drawing 7f3a91c2-6a0e-4d1b-9c55-2e8b7d10f4aa -->\n![A \\*starred\\* flow](/api/v1/notebooks/0a1b2c3d-1111-4222-8333-444455556666/attachments/9f8e7d6c-1111-4222-8333-444455556666/file)'
	],
	[
		'a drawing of another size stays text',
		'<!-- preston:drawing 7f3a91c2-6a0e-4d1b-9c55-2e8b7d10f4aa 60 -->'
	],
	['note style', '<!-- preston:note font=source-serif size=large -->\n\n# Title'],
	['note style with only a size', '<!-- preston:note size=small -->\n\nText'],
	['a note style with an unknown font stays text', '<!-- preston:note font=comic -->'],
	['image size and side', '![Beds](/files/b.png)<!-- preston:image 50 right -->'],
	[
		'image caption',
		'![Beds](/files/b.png)<!-- preston:image 50 right -->\n*The three beds, as of last fall.*'
	],
	['image caption without a marker stays text', '![Beds](/b.png)\n*Not a caption*'],
	['image marker in text', 'Before ![a](/a.png)<!-- preston:image 25 left --> after'],
	['image marker away from an image stays text', 'Text <!-- preston:image 25 left --> here'],
	['image of any size', '![Beds](/files/b.png)<!-- preston:image 37 left -->'],
	['image at the narrowest', '![Beds](/b.png)<!-- preston:image 10 center -->'],
	['an image narrower than that stays text', '![Beds](/b.png)<!-- preston:image 9 center -->'],
	['an image wider than its column stays text', '![Beds](/b.png)<!-- preston:image 101 center -->'],
	['an image size with a fraction stays text', '![Beds](/b.png)<!-- preston:image 50.5 center -->'],
	['an image size of 0 stays text', '![Beds](/b.png)<!-- preston:image 0 center -->'],
	['an image size in words stays text', '![Beds](/b.png)<!-- preston:image half center -->'],
	[
		'an image size with a leading zero stays text',
		'![Beds](/b.png)<!-- preston:image 050 center -->'
	],
	['image size with no side', '![Beds](/b.png)<!-- preston:image 50 -->'],
	['image as it is on a side', '![Beds](/b.png)<!-- preston:image auto right -->'],
	['image marker with neither', '![Beds](/b.png)<!-- preston:image auto -->'],
	['image as it is with a caption', '![Beds](/b.png)<!-- preston:image auto -->\n*The beds*'],
	['image with a size alone and a caption', '![Beds](/b.png)<!-- preston:image 30 -->\n*The beds*'],
	['image marker in text with a size alone', 'Before ![a](/a.png)<!-- preston:image 25 --> after'],
	['an image side alone stays text', '![Beds](/b.png)<!-- preston:image left -->'],
	['an image side in other words stays text', '![Beds](/b.png)<!-- preston:image auto middle -->'],
	['an image size in capitals stays text', '![Beds](/b.png)<!-- preston:image AUTO -->']
];

// Documents as the notes editor makes them, written out by Tiptap: the
// Markdown documents held before they were live, which the server reads
// once to make each one's first document.
const t = (text: string, marks?: (string | { type: string; attrs: object })[]): JSONContent =>
	marks
		? { type: 'text', text, marks: marks.map((m) => (typeof m === 'string' ? { type: m } : m)) }
		: { type: 'text', text };
const p = (...content: JSONContent[]): JSONContent =>
	content.length ? { type: 'paragraph', content } : { type: 'paragraph' };
const li = (...content: JSONContent[]): JSONContent => ({ type: 'listItem', content });
const ul = (...items: string[]): JSONContent => ({
	type: 'bulletList',
	content: items.map((s) => li(p(t(s))))
});
const task = (checked: boolean, ...content: JSONContent[]): JSONContent => ({
	type: 'taskItem',
	attrs: { checked },
	content
});
/** A table row of one kind of cell, each cell given its blocks, and the columns' alignment. */
const row = (kind: 'tableHeader' | 'tableCell', cells: JSONContent[][], align?: string[]) => ({
	type: 'tableRow',
	content: cells.map((content, i) =>
		align ? { type: kind, attrs: { align: align[i] }, content } : { type: kind, content }
	)
});
const img = (src: string, alt?: string, title?: string): JSONContent => ({
	type: 'image',
	attrs: { src, alt: alt ?? null, title: title ?? null }
});
const box = (kind: string, ...content: JSONContent[]): JSONContent => ({
	type: 'callout',
	attrs: { kind },
	content
});
const EDITOR: [string, JSONContent[]][] = [
	['set in with Tab', [p(t('\ttabbed'))]],
	['set in four', [p(t('    set in four'))]],
	['one space first', [p(t(' one space'))]],
	['Tab after a break', [p(t('before'), { type: 'hardBreak' }, t('\tafter'))]],
	['Tab before bold', [p(t('\t'), t('bold', ['bold']))]],
	['Tab in a quote', [{ type: 'blockquote', content: [p(t('\tquoted'))] }]],
	['Tab in a list', [{ type: 'bulletList', content: [li(p(t('\titem')))] }]],
	['Tab in a box', [box('note', p(t('\tnoted')))]],
	['Tab, then a hash', [p(t('\t# not a heading'))]],
	['Tab, then a dash', [p(t('\t- not a list'))]],
	['a year first', [p(t('1986. It was a hard year.'))]],
	['a long number first', [p(t('1234567890. A long number.'))]],
	['a number and a bracket', [p(t('4) not a list'))]],
	['leading plus', [p(t('+ not a list'))]],
	['dashes alone', [p(t('---'))]],
	['dashes and spaces alone', [p(t('-- -'))]],
	['dashes under text', [p(t('before'), { type: 'hardBreak' }, t('---'))]],
	['one equals sign under text', [p(t('before'), { type: 'hardBreak' }, t('='))]],
	['equals signs under text', [p(t('before'), { type: 'hardBreak' }, t('==='))]],
	["a table's rule under text", [p(t('before'), { type: 'hardBreak' }, t(':---'))]],
	['two breaks', [p(t('a'), { type: 'hardBreak' }, { type: 'hardBreak' }, t('b'))]],
	[
		'a heading with a hash last',
		[{ type: 'heading', attrs: { level: 2 }, content: [t('Part #')] }]
	],
	['a heading set in', [{ type: 'heading', attrs: { level: 2 }, content: [t('\tset in')] }]],
	['empty paragraphs', [p(t('a')), p(), p(), p(t('b'))]],
	['one empty paragraph', [p(t('a')), p(), p(t('b'))]],
	['three empty paragraphs', [p(t('a')), p(), p(), p(), p(t('b'))]],
	['empty paragraph first', [p(), p(t('a'))]],
	['empty paragraph last', [p(t('a')), p()]],
	['break last', [p(t('a'), { type: 'hardBreak' })]],
	[
		'breaks last in bold',
		[p(t('a', ['bold']), { type: 'hardBreak' }, { type: 'hardBreak' }), p(t('b'))]
	],
	['only a break', [p(t('a')), p({ type: 'hardBreak' }), p(t('b'))]],
	['leading hash', [p(t('# not a heading'))]],
	['leading dash', [p(t('- not a list'))]],
	['leading number', [p(t('1. not a list'))]],
	['leading angle', [p(t('> not a quote'))]],
	['underscores', [p(t('snake_case_name and *star*'))]],
	['backtick in code', [p(t('a`b', ['code']))]],
	[
		'link with title',
		[p(t('x', [{ type: 'link', attrs: { href: 'https://e.com', title: 'T' } }]))]
	],
	[
		'quotes and dashes beside marks',
		[
			p(t('“'), t('Stop!', ['italic']), t('” she said, ‘'), t('now.', ['bold']), t('’')),
			p(t('Well—'), t('no…', ['bold']), t('—and '), t('so.', ['strike']), t('…')),
			p(t('«'), t('Oui !', ['italic']), t('»'), t('。'), t('(so)', ['bold']), t('、'))
		]
	],
	['bold into italic', [p(t('a', ['bold']), t('b', ['bold', 'italic']), t('c', ['italic']))]],
	['spaces in bold', [p(t('x '), t(' bold ', ['bold']), t(' y'))]],
	[
		'break in heading',
		[{ type: 'heading', attrs: { level: 2 }, content: [t('a'), { type: 'hardBreak' }, t('b')] }]
	],
	[
		'code without language',
		[{ type: 'codeBlock', attrs: { language: null }, content: [t('x\n  y')] }]
	],
	['empty code', [{ type: 'codeBlock', attrs: { language: null } }]],
	[
		'diagram',
		[
			{
				type: 'codeBlock',
				attrs: { language: 'mermaid' },
				content: [t('sequenceDiagram\n  User->>App: Email\n  App-->>User: Link')]
			}
		]
	],
	[
		'list in quote',
		[
			{
				type: 'blockquote',
				content: [{ type: 'bulletList', content: [li(p(t('in quote')))] }, p(t('after'))]
			}
		]
	],
	[
		'loose list',
		[{ type: 'bulletList', content: [li(p(t('one')), p(t('two'))), li(p(t('three')))] }]
	],
	[
		'nested ordered',
		[
			{
				type: 'orderedList',
				attrs: { start: 1 },
				content: [li(p(t('a')), { type: 'orderedList', content: [li(p(t('b')))] })]
			}
		]
	],
	['empty list item', [{ type: 'bulletList', content: [li(p())] }]],
	...(['bulletList', 'orderedList'] as const).map((type): [string, JSONContent[]] => [
		`divider between words in a ${type}`,
		[
			{
				type,
				content: [li(p(t('Harbor')), { type: 'horizontalRule' }, p(t('Nets'))), li(p(t('Fish')))]
			}
		]
	]),
	[
		'list items with an empty line before other blocks',
		[
			{
				type: 'orderedList',
				content: [
					li(p(), { type: 'blockquote', content: [p(t('Quote'))] }),
					li(p(), { type: 'horizontalRule' }),
					li(p(), p(t('Nets')))
				]
			},
			{
				type: 'bulletList',
				content: [
					li(p(), { type: 'heading', attrs: { level: 2 }, content: [t('Rope')] }),
					li(p(), { type: 'codeBlock', content: [t('one\n\ntwo')] })
				]
			}
		]
	],
	[
		'dividers in a checklist and in a list in it',
		[
			{
				type: 'taskList',
				content: [
					task(true, p(t('Harbor')), { type: 'horizontalRule' }),
					task(
						false,
						p(t('Nets')),
						{ type: 'bulletList', content: [li(p(t('Rope')), { type: 'horizontalRule' })] },
						p(t('Fish'))
					)
				]
			}
		]
	],
	['tab', [p(t('a\tb'))]],
	[
		'tabs in lists and their code',
		(['bulletList', 'orderedList', 'taskList'] as const).map((type) => {
			const item = (...content: JSONContent[]) =>
				type === 'taskList' ? task(false, ...content) : li(...content);
			const code = {
				type: 'codeBlock',
				attrs: { language: null },
				content: [t('x:\n\ty\n\t\tz\tq')]
			};
			const inner = { type, content: [item(p(t('c\td')), code)] };
			return { type, content: [item(p(t('a\tb\nc\td')), code, inner), item(p(t('e\tf')))] };
		})
	],
	[
		'words that spell an empty line',
		[
			p(t('&nbsp;')),
			{ type: 'bulletList', content: [li(p(t('&nbsp;')))] },
			{ type: 'taskList', content: [task(false, p(t('&nbsp;'))), task(true, p())] },
			{
				type: 'table',
				content: [
					row('tableHeader', [[p(t('&nbsp;'))], [p()]]),
					row('tableCell', [[p(t('x')), p(t('&nbsp;')), p(), p(t('y'))], [p(t('&nbsp;'))]])
				]
			}
		]
	],
	['html-looking text', [p(t('<script>alert(1)</script>'))]],
	['strike and code', [p(t('x', ['strike', 'code']))]],
	['underline and bold', [p(t('u', ['underline', 'bold']))]],
	['soft break', [p(t('l1\nl2'))]],
	['only an empty paragraph', [p()]],
	[
		'checklist',
		[
			{
				type: 'taskList',
				content: [
					task(false, p(t('buy milk'))),
					task(true, p(t('call '), t('Dana', ['bold'])), {
						type: 'taskList',
						content: [task(false, p(t('nested')))]
					}),
					task(false, p())
				]
			}
		]
	],
	[
		'two checklists',
		[
			{ type: 'taskList', content: [task(false, p(t('a')))] },
			{ type: 'taskList', content: [task(true, p(t('b')))] }
		]
	],
	[
		'bullets then a checklist',
		[
			{ type: 'bulletList', content: [li(p(t('a')))] },
			{ type: 'taskList', content: [task(false, p(t('b')))] }
		]
	],
	['bracket text in a list', [{ type: 'bulletList', content: [li(p(t('[ ] not a task')))] }]],
	[
		'table',
		[
			{
				type: 'table',
				content: [
					row('tableHeader', [[p(t('Item'))], [p(t('Qty'))]]),
					row('tableCell', [[p(t('Milk'))], [p(t('2'))]]),
					row('tableCell', [[p(t('Eggs', ['bold']))], [p()]])
				]
			}
		]
	],
	[
		'aligned table',
		[
			{
				type: 'table',
				content: [
					row('tableHeader', [[p(t('a'))], [p(t('b'))], [p(t('c'))]], ['left', 'center', 'right']),
					row('tableCell', [[p(t('1'))], [p(t('2'))], [p(t('3'))]], ['left', 'center', 'right'])
				]
			}
		]
	],
	[
		'table with pipes',
		[
			{
				type: 'table',
				content: [
					row('tableHeader', [[p(t('a|b'))], [p(t('c|d', ['code']))]]),
					row('tableCell', [[p(t('x'), { type: 'hardBreak' }, t('y'))], [p(t('*z*'))]])
				]
			}
		]
	],
	[
		'table cell with two paragraphs',
		[
			{
				type: 'table',
				content: [row('tableHeader', [[p(t('h'))]]), row('tableCell', [[p(t('one')), p(t('two'))]])]
			}
		]
	],
	...['columns', 'fold', 'drawing', 'divider', 'table'].flatMap(
		(what): [string, JSONContent[]][] => {
			const blocks: Record<string, JSONContent> = {
				columns: {
					type: 'columns',
					attrs: { layout: '1:1' },
					content: ['Sun', 'Shade'].map((s) => ({ type: 'column', content: [p(t(s))] }))
				},
				fold: {
					type: 'fold',
					attrs: { open: true },
					content: [{ type: 'foldTitle', content: [t('Nets')] }, p(t('mended')), p()]
				},
				drawing: {
					type: 'drawingEmbed',
					attrs: {
						id: '7f3a91c2-6a0e-4d1b-9c55-2e8b7d10f4aa',
						name: 'Request flow',
						src: '/files/flow.png',
						size: 50
					}
				},
				divider: { type: 'horizontalRule' },
				table: { type: 'table', content: [row('tableHeader', [[p(t('h'))]])] }
			};
			const list = (type: string, item: string, attrs?: object) => ({
				type,
				...(attrs ? { attrs } : {}),
				content: [
					{ type: item, content: [p(t('Harbor')), blocks[what], p(t('after'))] },
					{ type: item, content: [p(), blocks[what]] },
					{ type: item, content: [p(t('Fish'))] }
				]
			});
			return [
				[
					`${what} in lists`,
					[
						list('bulletList', 'listItem'),
						list('orderedList', 'listItem', { start: 9 }),
						list('taskList', 'taskItem')
					]
				],
				[
					`${what} in a table cell`,
					[
						{
							type: 'table',
							content: [
								row('tableHeader', [[p(t('a'))], [p(t('b'))]], ['left', 'right']),
								row(
									'tableCell',
									[[blocks[what]], [p(t('one')), blocks[what], p()]],
									['left', 'right']
								)
							]
						},
						p(t('End'))
					]
				]
			];
		}
	),
	[
		'table with cells across columns and rows',
		[
			{
				type: 'table',
				content: [
					{
						type: 'tableRow',
						content: [
							{ type: 'tableHeader', attrs: { colspan: 2 }, content: [p(t('both'))] },
							{ type: 'tableHeader', attrs: { rowspan: 2, align: 'center' }, content: [p()] }
						]
					},
					row('tableCell', [[p(t('1'))], [p(t('2'))]])
				]
			}
		]
	],
	[
		'table with marks, breaks, pictures and empty lines in its cells',
		[
			{
				type: 'table',
				content: [
					row('tableHeader', [[p(t('h', ['underline']))]]),
					row('tableCell', [
						[
							p(
								t('x', [{ type: 'highlight', attrs: { color: 'green' } }]),
								{ type: 'hardBreak' },
								t('<br>')
							)
						]
					]),
					row('tableCell', [[p(t('one')), p(), p(t('two'))]]),
					row('tableCell', [
						[
							p({
								type: 'image',
								attrs: { src: '/a.png', alt: '', title: null, size: 50, side: 'left' }
							})
						]
					])
				]
			}
		]
	],
	[
		'pictures with captions among words, in a heading and in a cell',
		[
			p(t('see '), {
				type: 'image',
				attrs: { src: '/a.png', alt: 'a', title: null, caption: 'North "bed" --> 1' }
			}),
			{
				type: 'heading',
				attrs: { level: 2 },
				content: [
					{ type: 'image', attrs: { src: '/a.png', alt: 'a', title: null, size: 50 } },
					t(' Plan')
				]
			}
		]
	],
	[
		'marks right before and after letters',
		[
			p(t('so', ['bold', 'italic']), t('on')),
			p(t('on'), t('(so)', ['bold']), t('on')),
			p(t('so.', ['bold', 'strike']), t('next', ['italic']), t('one')),
			p(t('so', ['bold', 'underline']), t('😀'), t('😀', ['italic']), t('x'))
		]
	],
	['spaces alone in bold', [p(t('a', ['bold']), t(' '), t(' ', ['bold']), t('b'))]],
	[
		'lists in lists that do not begin with 1, or are two of a kind',
		[
			{
				type: 'bulletList',
				content: [
					li(p(t('a')), { type: 'orderedList', attrs: { start: 7 }, content: [li(p(t('b')))] }),
					li(p(t('c')), ul('d'), ul('e')),
					li(p(t('f')), p(), p(t('g')))
				]
			},
			{ type: 'orderedList', attrs: { start: 0 }, content: [li(p(t('z')))] }
		]
	],
	['a box that begins with a divider', [box('note', { type: 'horizontalRule' }, p(t('x')))]],
	['table without a header row', [{ type: 'table', content: [row('tableCell', [[p(t('x'))]])] }]],
	['image', [p(img('/files/a.png', 'A seedling', 'Spring'))]],
	['image between bold text', [p(t('see ', ['bold']), img('/b.png', 'b'), t(' here', ['bold']))]],
	['image with odd alt and src', [p(img('/a b(1).png', 'a [b] \\ c'))]],
	['image with an empty alt', [p(img('/c.png', ''))]],
	[
		'boxes',
		[
			box('note', p(t('Read this first.'))),
			box('tip', p(t('One')), { type: 'bulletList', content: [li(p(t('two')))] }),
			box('important', p(t('x'))),
			box('warning', p()),
			box('caution', { type: 'blockquote', content: [p(t('quoted'))] })
		]
	],
	['box marker text in a quote', [{ type: 'blockquote', content: [p(t('[!NOTE]')), p(t('x'))] }]],
	[
		'every highlight color',
		[
			p(
				...['yellow', 'green', 'blue', 'pink', 'red', 'orange', 'purple', 'gray'].flatMap((c) => [
					t(c, [{ type: 'highlight', attrs: { color: c } }]),
					t(' ')
				]),
				t('end')
			)
		]
	],
	[
		'highlights, fonts and sizes',
		[
			p(
				t('a ', [{ type: 'highlight', attrs: { color: 'green' } }]),
				t('b', [{ type: 'highlight', attrs: { color: 'green' } }, 'bold']),
				t(' c '),
				t('serif', [{ type: 'textStyle', attrs: { font: 'source-serif', size: null } }]),
				t(' '),
				t('huge', [{ type: 'textStyle', attrs: { font: null, size: 'huge' } }, 'italic'])
			)
		]
	],
	[
		'columns',
		[
			{
				type: 'columns',
				attrs: { layout: '2:1' },
				content: [
					{
						type: 'column',
						content: [p(t('Sun', ['bold'])), { type: 'bulletList', content: [li(p(t('a')))] }]
					},
					{ type: 'column', content: [p()] }
				]
			},
			{
				type: 'columns',
				attrs: { layout: '1:1:1' },
				content: [
					{ type: 'column', content: [p(t('a'))] },
					{ type: 'column', content: [box('tip', p(t('b')))] },
					{ type: 'column', content: [p(img('/c.png', 'c'))] }
				]
			}
		]
	],
	[
		'folds',
		[
			{
				type: 'fold',
				attrs: { open: true },
				content: [
					{ type: 'foldTitle', content: [t('Soil <mix> & more')] },
					p(t('x')),
					{ type: 'bulletList', content: [li(p(t('y')))] }
				]
			},
			{ type: 'fold', attrs: { open: false }, content: [{ type: 'foldTitle' }, p()] }
		]
	],
	[
		'a note style',
		[{ type: 'noteStyle', attrs: { font: 'nunito', size: 'large' } }, p(t('under it'))]
	],
	[
		'drawings',
		[
			{
				type: 'drawingEmbed',
				attrs: {
					id: '7f3a91c2-6a0e-4d1b-9c55-2e8b7d10f4aa',
					name: 'Request flow',
					src: '/api/v1/notebooks/0a1b2c3d-1111-4222-8333-444455556666/attachments/9f8e7d6c-1111-4222-8333-444455556666/file',
					size: null
				}
			},
			{
				type: 'drawingEmbed',
				attrs: {
					id: '7f3a91c2-6a0e-4d1b-9c55-2e8b7d10f4aa',
					name: 'a *star* [x]',
					src: '/api/v1/notebooks/0a1b2c3d-1111-4222-8333-444455556666/attachments/9f8e7d6c-1111-4222-8333-444455556666/file',
					size: 75
				}
			},
			{
				type: 'drawingEmbed',
				attrs: {
					id: '7f3a91c2-6a0e-4d1b-9c55-2e8b7d10f4aa',
					name: '',
					src: '',
					size: null
				}
			}
		]
	],
	[
		'images with a size, side and caption',
		[
			p({
				type: 'image',
				attrs: {
					src: '/b.png',
					alt: 'Beds',
					title: null,
					size: 50,
					side: 'right',
					caption: 'The beds'
				}
			}),
			p({ type: 'image', attrs: { src: '/c.png', alt: 'C', title: null, size: 25, side: 'left' } }),
			p(
				t('see '),
				{
					type: 'image',
					attrs: { src: '/d.png', alt: 'D', title: null, size: 100, side: 'center' }
				},
				t(' here')
			)
		]
	],
	[
		'images of any size',
		[
			p({
				type: 'image',
				attrs: { src: '/b.png', alt: 'B', title: null, size: 37, side: 'right', caption: 'Beds' }
			}),
			p({ type: 'image', attrs: { src: '/c.png', alt: 'C', title: null, size: 10, side: 'left' } }),
			p(
				t('see '),
				{
					type: 'image',
					attrs: { src: '/d.png', alt: 'D', title: null, size: 99, side: 'center' }
				},
				t(' here')
			)
		]
	],
	[
		'images with a size or a side alone',
		[
			p({ type: 'image', attrs: { src: '/b.png', alt: 'B', title: null, size: 50, side: null } }),
			p({
				type: 'image',
				attrs: { src: '/c.png', alt: 'C', title: null, size: null, side: 'right' }
			}),
			p({
				type: 'image',
				attrs: { src: '/d.png', alt: 'D', title: null, size: null, side: 'center', caption: 'Dd' }
			}),
			p({
				type: 'image',
				attrs: { src: '/e.png', alt: 'E', title: null, size: 40, side: null, caption: 'Ee' }
			}),
			p(
				t('see '),
				{
					type: 'image',
					attrs: { src: '/f.png', alt: 'F', title: null, size: 75, side: null }
				},
				t(' here')
			)
		]
	],
	[
		'an image as it is with a caption',
		[
			p({
				type: 'image',
				attrs: { src: '/b.png', alt: 'B', title: null, size: null, side: null, caption: 'Beds' }
			}),
			p({ type: 'image', attrs: { src: '/c.png', alt: 'C', title: null } })
		]
	],
	[
		'images of sizes they cannot have',
		[0, 9, 101, 50.5, '50'].map((size) =>
			p({ type: 'image', attrs: { src: '/e.png', alt: 'E', title: null, size, side: 'center' } })
		)
	],
	[
		'groceries',
		[
			{ type: 'heading', attrs: { level: 2 }, content: [t('Groceries')] },
			{
				type: 'bulletList',
				content: [li(p(t('Milk'))), li(p(t('Eggs ', []), t('(free range)', ['italic'])))]
			},
			p(
				t('Ask '),
				t('Dana', ['bold']),
				t(' about the '),
				t('recipe', [{ type: 'link', attrs: { href: 'https://example.com/r' } }]),
				t('.')
			)
		]
	]
];

/** The Markdown cases: what Tiptap reads from each. */
export function parseCases() {
	const out: { name: string; md: string; json: JSONContent }[] = [];
	for (const [name, md] of HAND) out.push({ name, md, json: parseMarkdown(md) });
	for (const [name, content] of EDITOR) {
		const md = writeMarkdown({ type: 'doc', content });
		out.push({ name: `written by the editor: ${name}`, md, json: parseMarkdown(md) });
	}
	return out;
}

/**
 * The documents the server writes as Markdown: what the editor makes,
 * with the empty paragraphs Markdown cannot hold left out, since those
 * the server's Markdown drops.
 */
export function renderCases() {
	const out: { name: string; json: JSONContent }[] = [];
	const seen = new Set<string>();
	const add = (name: string, json: JSONContent) => {
		const key = JSON.stringify(json);
		if (seen.has(key)) return;
		seen.add(key);
		out.push({ name, json });
	};
	for (const [name, content] of EDITOR) add(name, { type: 'doc', content });
	for (const c of parseCases()) add(`read from ${c.name}`, c.json);
	return out;
}

/** A headless editor that writes to Yjs as Tiptap's Collaboration extension does. */
class YEditor {
	ydoc = new Y.Doc();
	frag: Y.XmlFragment;
	updates: Uint8Array[] = [];
	doc!: PMNode;
	meta!: ReturnType<typeof initProseMirrorDoc>['meta'];
	constructor(clientID: number) {
		this.ydoc.clientID = clientID;
		this.frag = this.ydoc.getXmlFragment(FRAGMENT);
		this.ydoc.on('update', (u: Uint8Array, origin: unknown) => {
			if (origin !== 'remote') this.updates.push(u);
		});
		this.resync();
	}
	resync() {
		const { doc, meta } = initProseMirrorDoc(this.frag, schema);
		this.doc = doc.content.size ? doc : schema.topNodeType.createAndFill()!;
		this.meta = meta;
	}
	edit(fn: (state: EditorState) => EditorState['tr']) {
		const state = EditorState.create({ doc: this.doc, schema });
		this.doc = fn(state).doc;
		this.ydoc.transact(
			() => updateYFragment(this.ydoc, this.frag, this.doc, this.meta),
			ySyncPluginKey
		);
	}
	apply(update: Uint8Array) {
		Y.applyUpdate(this.ydoc, update, 'remote');
		this.resync();
	}
	setContent(json: JSONContent) {
		this.edit((s) => s.tr.replaceWith(0, s.doc.content.size, schema.nodeFromJSON(json).content));
	}
	insertAt(needle: string, text: string, after = false) {
		this.edit((s) => {
			let at = -1;
			s.doc.descendants((n, pos) => {
				if (at >= 0 || !n.isText) return at < 0;
				const i = n.text!.indexOf(needle);
				if (i >= 0) at = pos + i + (after ? needle.length : 0);
				return false;
			});
			if (at < 0) throw new Error(`no ${needle}`);
			return s.tr.insertText(text, at);
		});
	}
	json() {
		return yXmlFragmentToProsemirrorJSON(this.frag) as JSONContent;
	}
}

const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');

/** Yjs updates as the editor writes them, alone and from two devices at once, and what they merge to. */
export function yjsCases() {
	const out: { name: string; updates: string[]; json: JSONContent }[] = [];
	const start = parseMarkdown(
		'## Plan\n\nBuy **cedar** boards and *screws*.\n\n- measure\n- cut\n\n```\nlength = 8ft\n```'
	);

	const one = new YEditor(101);
	one.setContent(start);
	one.insertAt('boards', 'long ', false);
	out.push({ name: 'one device', updates: one.updates.map(b64), json: one.json() });

	// Two devices start from the same document, each edits offline, then
	// they meet: both edits stay, including two at the same place.
	const a = new YEditor(201);
	a.setContent(start);
	const b = new YEditor(202);
	for (const u of a.updates) b.apply(u);
	const shared = a.updates.length;
	a.insertAt('Plan', ' for the beds', true);
	b.insertAt('Plan', ' (draft)', true);
	b.insertAt('screws', 'brass ', false);
	a.insertAt('length', 'max ', false);
	for (const u of b.updates.slice(0)) a.apply(u);
	for (const u of a.updates.slice(shared)) b.apply(u);
	if (JSON.stringify(a.json()) !== JSON.stringify(b.json()))
		throw new Error('the two devices did not converge');
	out.push({
		name: 'two devices offline',
		updates: [...a.updates, ...b.updates].map(b64),
		json: a.json()
	});

	// A document emptied and written again.
	const c = new YEditor(301);
	c.setContent(parseMarkdown('First draft.'));
	c.setContent(parseMarkdown('# Rewritten\n\nAll new.'));
	out.push({ name: 'rewritten', updates: c.updates.map(b64), json: c.json() });

	// Every kind of block, then text typed into a table cell.
	const d = new YEditor(401);
	d.setContent(
		parseMarkdown(
			'- [ ] seeds\n- [x] soil\n\n| Bed | Size |\n| :-- | --: |\n| North | 4 |\n\n![Bed](/files/bed.png "North bed")\n\n> [!WARNING]\n> Frost on Friday.\n\n```go\nx := 1\n```'
		)
	);
	d.insertAt('North', ' bed', true);
	out.push({ name: 'every kind of block', updates: d.updates.map(b64), json: d.json() });
	return out;
}

/** Everything in shared/doc-vectors.json except the Markdown the server writes, which the Go tests fill in. */
export function buildVectors() {
	return {
		_comment:
			"Live documents: the editor's answers, from web/src/lib/docs/vectors.ts. parse: Markdown and what Tiptap reads from it. render: documents and the Markdown the server writes for them (md, filled by the Go tests with -update), which Tiptap must read back as the same document. yjs: updates as y-tiptap writes them and the document they merge to. Compare documents after normalizing as y-tiptap stores them: node attributes with defaults and no nulls, mark attributes with defaults, marks by name, no empty content.",
		schema: schemaDefaults(),
		parse: parseCases(),
		render: renderCases(),
		yjs: yjsCases()
	};
}

/**
 * A document as y-tiptap stores it, so two that mean the same compare
 * equal (server/internal/ydoc Normalize does the same): node attributes
 * with defaults and no nulls, mark attributes with defaults, marks by
 * name, adjacent text with the same marks joined, no empty content.
 */
export function normalize(node: JSONContent): JSONContent {
	const defaults = schemaDefaults();
	const out: JSONContent = { type: node.type };
	if (node.type === 'text') {
		out.text = node.text;
		if (node.marks?.length)
			out.marks = node.marks
				.map((m) => {
					const attrs = { ...(defaults.marks[m.type!] ?? {}), ...(m.attrs ?? {}) };
					return Object.keys(attrs).length ? { type: m.type, attrs } : { type: m.type };
				})
				.sort((a, b) => (a.type! < b.type! ? -1 : 1));
		return out;
	}
	if (node.type !== 'doc') {
		const attrs: Record<string, unknown> = {
			...(defaults.nodes[node.type!] ?? {}),
			...(node.attrs ?? {})
		};
		for (const k of Object.keys(attrs)) if (attrs[k] === null) delete attrs[k];
		if (Object.keys(attrs).length) out.attrs = attrs;
	}
	const content: JSONContent[] = [];
	for (const c of node.content ?? []) {
		const n = normalize(c);
		if (n.type === 'text') {
			if (!n.text) continue;
			const last = content.at(-1);
			if (last?.type === 'text' && JSON.stringify(last.marks) === JSON.stringify(n.marks)) {
				last.text += n.text!;
				continue;
			}
		}
		content.push(n);
	}
	if (content.length) out.content = content;
	return out;
}

/** Stable JSON of a normalized document, keys in order. */
export function canonical(node: JSONContent): string {
	const sort = (v: unknown): unknown =>
		Array.isArray(v)
			? v.map(sort)
			: v && typeof v === 'object'
				? Object.fromEntries(
						Object.keys(v as object)
							.sort()
							.map((k) => [k, sort((v as Record<string, unknown>)[k])])
					)
				: v;
	return JSON.stringify(sort(normalize(node)));
}
