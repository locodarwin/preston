import { getSchema, type JSONContent } from '@tiptap/core';
import { markdownReader } from './ownMarkdown';
import { yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { FRAGMENT } from '../sync/liveBody';
import { docExtensions } from './extensions';
import { headless } from './headless';
import { MarkdownCopy, placeIn, putTogether, takeIn } from './markdownCopy';
import { noteUndo } from './undo';

const extensions = docExtensions();
const schema = getSchema(extensions);
const markdown = markdownReader(extensions);
const parse = (md: string) => markdown.parse(md) as JSONContent;
const read = (y: Y.Doc) =>
	markdown.serialize(yXmlFragmentToProsemirrorJSON(y.getXmlFragment(FRAGMENT))).trim();

function noteOf(md: string) {
	const y = new Y.Doc();
	new MarkdownCopy(y, schema).write(parse(md));
	return y;
}
const above = (md: string) => md.replace('Bravo', 'NEW\n\nBravo');
/** Has two devices' notes say the same, as sync does. */
function sync(a: Y.Doc, b: Y.Doc) {
	Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
	Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
}

describe("a note's Markdown view", () => {
	it('writes the note', () => {
		const md = '# Plan\n\n- one\n- two\n\n**Bold** words';
		expect(read(noteOf(md))).toBe(md);
		expect(read(noteOf(''))).toBe('');
	});

	it('leaves the empty line at the end of a note for whoever is to write in it', () => {
		for (const md of ['Harbor\n\nEnd', 'Harbor\n\n- one\n- two', 'Harbor']) {
			const here = noteOf(`${md}\n\n&nbsp;`);
			const there = new Y.Doc();
			sync(here, there);
			const copy = new MarkdownCopy(here, schema);
			const line = there.getXmlFragment(FRAGMENT).toArray().at(-1) as Y.XmlElement;
			line.insert(0, [new Y.XmlText('Theirs')]);
			copy.write(parse(md.replace('Harbor', 'Harbor, mine')));
			copy.write(parse(md.replace('Harbor', 'Harbor, mine too')));
			sync(here, there);
			expect(read(here)).toBe(`${md.replace('Harbor', 'Harbor, mine too')}\n\nTheirs`);
		}
	});

	it('keeps the words around a checklist or a divider in a list, which are not read as lines', () => {
		const words = (md: string) => {
			const here = headless(noteOf('Before.'));
			new MarkdownCopy(here.doc, schema).write(parse(md));
			const text = here.text();
			here.close();
			return text.match(/[A-Z]\w+/g);
		};
		expect(words('- Harbor\n  - [ ] Boats\n\n  **Nets** Rope\n- Fish\n\nEnd')).toEqual([
			'Harbor',
			'Boats',
			'Nets',
			'Rope',
			'Fish',
			'End'
		]);
		expect(words('- Harbor\n  ---\n\n  Nets\n\nEnd')).toEqual(['Harbor', 'Nets', 'End']);
		expect(words('1. Harbor\n2. Nets\n   ---\n\nEnd')).toEqual(['Harbor', 'Nets', 'End']);
	});

	it('keeps what was typed over a code block that is only begun, set in by a space or more', () => {
		for (const [md, is] of [
			['Tide\n\nNEW here\n\n  ```', 'Tide\n\nNEW here\n\n```\n\n```'],
			['Tide\n\n ```\nNEW here', 'Tide\n\n```\nNEW here\n```'],
			['Tide\n\n   ~~~\nNEW here\n   ~~~\n\nOut', 'Tide\n\n```\nNEW here\n```\n\nOut']
		]) {
			const y = noteOf('Tide');
			new MarkdownCopy(y, schema).write(parse(md));
			expect(read(y)).toBe(is);
		}
	});

	it("leaves everyone's words in their lines on a long note, wherever it is changed", () => {
		const line = (i: number) => `Line ${i} of the long note`;
		// The note ends in an empty line, which its Markdown doesn't have.
		const md = Array.from({ length: 260 }, (_, i) => line(i)).join('\n\n');
		for (const change of [
			(s: string) => s.replace(line(5), `NEW one\n\n${line(5)}`),
			(s: string) => s.replace(`${line(5)}\n\n`, ''),
			(s: string) => s.replace(line(5), `NEW one\n\n${line(5)}`).replace(line(255), 'Else')
		]) {
			const here = noteOf(`${md}\n\n&nbsp;`);
			const there = new Y.Doc();
			sync(here, there);
			const view = new MarkdownCopy(here, schema);
			const lines = there.getXmlFragment(FRAGMENT).toArray() as Y.XmlElement[];
			const theirs = lines[150].get(0) as Y.XmlText;
			theirs.insert(theirs.length, ' BEN');
			// A comment on a word is a place in the note, as this is.
			const comment = Y.createRelativePositionFromTypeIndex(theirs, 5);
			view.write(parse(change(md)));
			sync(here, there);
			expect(read(here)).toBe(change(md).replace(line(150), `${line(150)} BEN`));
			const place = Y.createAbsolutePositionFromRelativePosition(comment, there)!;
			expect(place.index).toBe(5);
			expect(String(place.type)).toBe(`${line(150)} BEN`);
		}
	});

	it('leaves in what came from elsewhere since its text was read', () => {
		const here = noteOf('Before.');
		const view = new MarkdownCopy(here, schema);
		const there = new Y.Doc();
		sync(here, there);
		new MarkdownCopy(there, schema).write(parse('Before.\n\nFrom elsewhere.'));
		sync(here, there);
		view.write(parse('Before. More.'));
		view.write(parse('Before. More. And more.'));
		expect(read(here)).toBe('Before. More. And more.\n\nFrom elsewhere.');
		sync(here, there);
		expect(read(there)).toBe(read(here));
	});

	it('takes out what was taken out in it, and nothing else', () => {
		const here = noteOf('One.\n\nTwo.\n\nThree.');
		const view = new MarkdownCopy(here, schema);
		new MarkdownCopy(here, schema).write(parse('One.\n\nTwo.\n\nThree. Four.'));
		view.write(parse('One.\n\nThree.'));
		expect(read(here)).toBe('One.\n\nThree. Four.');
		// A paragraph deleted whole goes with what was written in it meanwhile, as in the editor.
		view.write(parse('One.'));
		expect(read(here)).toBe('One.');
	});

	/** One person changes a note in its Markdown view while another types after a word in it. */
	function meanwhile(
		blocks: JSONContent[],
		emptied: boolean,
		edit: (md: string) => string,
		word: string,
		says: string
	) {
		const [here, there] = [headless(new Y.Doc()), headless(new Y.Doc())];
		here.editor.commands.setContent({ type: 'doc', content: blocks });
		// A line that words were taken out of again is empty in another way.
		if (emptied) {
			const empty: number[] = [];
			here.editor.state.doc.descendants((n, pos) => {
				if (n.isTextblock && !n.content.size) empty.unshift(pos + 1);
			});
			for (const at of empty) {
				here.editor.view.dispatch(here.editor.state.tr.insertText('x', at));
				here.editor.view.dispatch(here.editor.state.tr.delete(at, at + 1));
			}
		}
		sync(here.doc, there.doc);
		const view = new MarkdownCopy(here.doc, schema);
		const md = here.editor.getMarkdown();
		there.editor.state.doc.descendants((n, pos) => {
			if (n.isText && n.text!.endsWith(word))
				there.editor.commands.setTextSelection(pos + n.nodeSize);
		});
		there.type(says);
		view.write(parse(edit(md)));
		sync(here.doc, there.doc);
		expect(there.text()).toBe(here.text());
		const text = here.text();
		here.close();
		there.close();
		return text.split('\n').filter(Boolean);
	}
	const p = (text = ''): JSONContent => ({
		type: 'paragraph',
		content: text ? [{ type: 'text', text }] : []
	});
	const list = (...lines: string[]): JSONContent => ({
		type: 'bulletList',
		content: lines.map((text) => ({ type: 'listItem', content: [p(text)] }))
	});

	describe.each([
		['made empty', false],
		['emptied', true]
	])('keeps what someone types meanwhile in its own paragraph, with lines %s', (_, emptied) => {
		it.each([
			['between the others', [p('Alpha'), p(), p('Bravo'), p(), p('Charlie')]],
			['at the end', [p('Alpha'), p('Bravo'), p('Charlie'), p()]],
			['at both ends', [p(), p('Alpha'), p('Bravo'), p('Charlie'), p(), p()]]
		])('%s', (_, blocks) => {
			expect(meanwhile(blocks, emptied, above, 'Bravo', ' was late')).toEqual([
				'Alpha',
				'NEW',
				'Bravo was late',
				'Charlie'
			]);
		});

		it('in a list', () => {
			const blocks = [list('Alpha', '', 'Bravo', '', 'Charlie'), p()];
			const edit = (md: string) => md.replace('- Bravo', '- NEW\n- Bravo');
			expect(meanwhile(blocks, emptied, edit, 'Bravo', ' was late')).toEqual([
				'Alpha',
				'NEW',
				'Bravo was late',
				'Charlie'
			]);
		});
	});

	it.each([
		['a line break', 'Bravo\\\nCharlie', '\\\nCharlie'],
		['a picture', 'Bravo![x](/a/b)', '![x](/a/b)']
	])(
		'takes out words beside %s with what someone types in them, and Enter works on',
		(_, was, now) => {
			for (const typed of ['', 'late ']) {
				const here = headless(noteOf(`Alpha\n\n${was}\n\nDelta`));
				const errors: unknown[] = [];
				const there = headless(new Y.Doc());
				sync(here.doc, there.doc);
				const view = new MarkdownCopy(here.doc, schema);
				there.editor.commands.setTextSelection(there.text().indexOf('Bravo') + 7);
				there.type(typed);
				view.write(parse(`Alpha\n\n${now}\n\nDelta`));
				sync(here.doc, there.doc);
				for (const [h, word] of [
					[here, 'Kelp'],
					[there, 'Sand']
				] as const) {
					h.editor.commands.setTextSelection(6);
					try {
						h.press('Enter');
					} catch (err) {
						errors.push(err);
					}
					h.type(word);
					sync(here.doc, there.doc);
				}
				expect(errors).toEqual([]);
				expect(there.text()).toBe(here.text());
				expect(
					here
						.text()
						.match(/\w+/g)!
						.filter((w) => w !== 'Charlie')
				).toEqual(['Alpha', 'Sand', 'Kelp', 'Delta']);
				here.close();
				there.close();
			}
		}
	);

	it('is one edit to undo', () => {
		const here = noteOf('Before.');
		const undo = noteUndo(here.getXmlFragment(FRAGMENT));
		new MarkdownCopy(here, schema).write(parse('Before. More.'));
		undo.undo();
		expect(read(here)).toBe('Before.');
	});

	it('loses no word that anyone writes, whoever writes when', () => {
		let seed = 11;
		const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
		const START =
			'# Plan\n\nThe harbor at dawn.\n\n- nets\n- ropes\n- lamps\n\n> A quiet word.\n\nThe *last* boat.';
		for (let round = 0; round < 60; round++) {
			// Two windows with the Markdown view open, and the text each shows.
			const docs = [noteOf(START), new Y.Doc()];
			sync(docs[0], docs[1]);
			const views = docs.map((d) => new MarkdownCopy(d, schema));
			const texts = docs.map(read);
			const wrote: string[] = [];
			for (let step = 0; step < 40; step++) {
				const who = rnd(2);
				const what = rnd(16);
				if (what < 4) sync(docs[0], docs[1]);
				else if (what < 7) {
					// Its text is read again, as when nothing typed is waiting.
					views[who].catchUp();
					texts[who] = read(docs[who]);
				} else {
					// A word, or now and then a paragraph, somewhere in the text.
					const word = `new${round}x${step}y`;
					wrote.push(word);
					const lines = texts[who].split('\n');
					const at = rnd(lines.length);
					if (lines[at] === '') lines.splice(at, 0, '', word);
					else lines[at] += ` ${word}`;
					texts[who] = lines.join('\n');
					views[who].write(parse(texts[who]));
				}
			}
			sync(docs[0], docs[1]);
			sync(docs[0], docs[1]);
			const end = read(docs[0]);
			expect(read(docs[1])).toBe(end);
			for (const word of wrote) expect(end.split(word).length, `${word} in ${end}`).toBe(2);
			for (const word of ['harbor', 'nets', 'ropes', 'lamps', 'quiet', 'last'])
				expect(end.split(word).length).toBe(2);
		}
	});
});

describe('a text kept whole', () => {
	it('has what both did to it at once', () => {
		const merged = (base: string, mine: string, theirs: string) =>
			markdown.serialize(putTogether(schema, parse(base), parse(mine), parse(theirs))).trim();
		expect(merged('## Who\n\n## Voice', '## Who\n\nMine.\n\n## Voice', '## Who\n\n## Speech')).toBe(
			'## Who\n\nMine.\n\n## Speech'
		);
		expect(merged('One', 'One', 'Two')).toBe('Two');
		const lines = 'Alpha\n\n&nbsp;\n\nBravo\n\n&nbsp;\n\nCharlie\n\n&nbsp;';
		const both = merged(lines, above(lines), lines.replace('Bravo', 'Bravo was late'));
		expect(both.match(/\w[\w ]+/g)).toEqual(['Alpha', 'NEW', 'Bravo was late', 'Charlie']);
		expect(merged('', 'Mine', '')).toBe('Mine');
	});
});

describe('the cursor when the text is read again', () => {
	it('stays by its words', () => {
		expect(placeIn('One two', 'One two three', 3)).toBe(3);
		expect(placeIn('One two', 'Zero. One two', 7)).toBe(13);
		expect(placeIn('One two', 'One, one and a half, two', 7)).toBe(24);
		expect(placeIn('One two', 'One two', 5)).toBe(5);
		// In words that are gone: where they were.
		expect(placeIn('One two three', 'One three', 6)).toBe(4);
	});

	it('stays in its line, whatever others do above it and below it', () => {
		const at = (md: string) => [md.replace('|', ''), md.indexOf('|')] as const;
		for (const [before, after] of [
			['Harbor\n\nMiddle|\n\nEnd', 'Harbor up\n\nMiddle|\n\nEnd up'],
			['- one\n- one|\n- one\n\nEnd', 'New\n\n- one\n- one|\n- one\n\nEnd of it'],
			['Harbor\n\nMid|dle\n\nEnd', 'New\n\nThe Mid|dle one\n\nEnd up'],
			['Harbor\n\n|End', 'New\n\n|End'],
			['Harbor|', 'Harbor|\n\nMore'],
			// After a space, just typed.
			['lights go |\n\nEnd', 'lights|\n\nEnd'],
			['Top\n\nlights |\n\nEnd', 'New\n\nTop\n\nlights |\n\nEnd'],
			['Top\n\nlights |', 'New\n\nTop\n\nthe lights|'],
			['one\n\n|two', 'one\n\nnew\n\n|two'],
			['Top\n\nMiddle|\n\nEnd', 'Top\n\nNew\n\nMiddle| one\n\nEnd up']
		]) {
			const [from, pos] = at(before!);
			const [to, want] = at(after!);
			expect(placeIn(from, to, pos), after).toBe(want);
		}
	});
});

describe('what comes in while something is typed that the note writes another way', () => {
	it('is taken in, and the lines typed stay as they were typed', () => {
		const was = 'Top\n\n- one\n- two\n\nHarbor lights\n\nEnd';
		const typed = was.replaceAll('- ', '* ');
		const now = was.replace('Harbor lights', 'Harbor\n\nRed lights').replace('End', 'The end');
		const both = takeIn(typed, was, now);
		expect(both).toBe(now.replaceAll('- ', '* '));
		expect(markdown.serialize(parse(both)).trim()).toBe(now);
		expect(takeIn(typed, was, was)).toBe(typed);
		expect(takeIn(was, was, now)).toBe(now);
		expect(takeIn('Top _so_', 'Top *so*', 'Top *so*\n\nEnd')).toBe('Top _so_\n\nEnd');
	});

	const says = (md: string) => markdown.serialize(parse(md)).trim();
	it('is taken in beside what is typed, also right above it, under it and in its line', () => {
		for (const [typed, theirs, both] of [
			[
				'Top\n\nMiddle _x_\n\nEnd',
				'Top\n\nNew\n\nMiddle *x*\n\nEnd',
				'Top\n\nNew\n\nMiddle _x_\n\nEnd'
			],
			['Notes _x_\n\nEnd', 'The Notes *x*, too\n\nEnd', 'The Notes _x_, too\n\nEnd'],
			// A new line, begun.
			['Top\n\nMiddle\n\n\nEnd', 'Top\n\nMiddle\n\nEnd up', 'Top\n\nMiddle\n\n\nEnd up'],
			// Half of what makes words italic, a link and a list.
			['Middle *so\n\nEnd', 'New\n\nMiddle \\*so\n\nEnd', 'New\n\nMiddle *so\n\nEnd'],
			['Middle [the\n\nEnd', 'New\n\nMiddle \\[the\n\nEnd up', 'New\n\nMiddle [the\n\nEnd up'],
			['Middle\n- \n\nEnd', 'New\n\n## Middle\n\nEnd', 'New\n\nMiddle\n- \n\nEnd']
		]) {
			expect(takeIn(typed!, says(typed!), theirs!), theirs).toBe(both);
			expect(says(both!)).toBe(says(theirs!));
		}
	});

	it('stands where both changed the same words', () => {
		expect(takeIn('* one _so_', '- one *so*', '- one *thus*')).toBe('* one *thus*');
		expect(takeIn('* one\n\n* two', '- one\n\n- two', '- one more\n\n- two', true)).toBe(
			'- one more\n\n- two'
		);
	});
});
