// Lines and lists that two people write in at random (listRuns.ts). A longer run, by
// hand, for so many seconds and from a seed of your own:
//   LIST_SECONDS=60 LIST_FROM=100 npx vitest run --silent=false src/lib/docs/listRuns.spec.ts
// A run that fails names its seed; LIST_FROM=<seed> LIST_SECONDS=1 begins with it.
import type { JSONContent } from '@tiptap/core';
import { yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { random } from '../random';
import { FRAGMENT } from '../sync/liveBody';
import { receive } from '../sync/lost';
import { headless } from './headless';
import { listRun, unique, unsaid, type Both, type Writing } from './listRuns';
import { MarkdownCopy } from './markdownCopy';

const p = (text = ''): JSONContent => ({
	type: 'paragraph',
	content: text ? [{ type: 'text', text }] : []
});
const item = (...content: JSONContent[]): JSONContent => ({ type: 'listItem', content });
const list = (...content: JSONContent[]): JSONContent => ({ type: 'bulletList', content });
/** Lines and lists to begin with, of letters that come once each and are never typed. */
function start(): JSONContent[] {
	let letter = 0x9000;
	const two = () => String.fromCharCode(letter++, letter++);
	return [
		p(two()),
		list(item(p(two()), list(item(p(two()))), p(two()))),
		p(two()),
		p(),
		list(item(p(two()))),
		p(two())
	];
}
/** Many lines that say what others say too, with those of a short note between them. */
function long(r: () => number): JSONContent[] {
	const same = [
		'The tide was out.',
		'Nobody spoke.',
		'aa',
		'The tide \u{1f30a} was out.',
		'\u{1f30a}'
	];
	const lines = (n: number) => Array.from({ length: n }, () => p(same[Math.floor(r() * 5)]));
	return [...lines(110), ...start(), ...lines(110)];
}

/** The text of each line that holds two texts side by side. */
function twice(parent: Y.XmlFragment): string {
	const all = parent.toArray();
	return all.some((x, i) => x instanceof Y.XmlText && all[i + 1] instanceof Y.XmlText)
		? parent.toString()
		: all.map((x) => (x instanceof Y.XmlElement ? twice(x) : '')).join('');
}

const isLine = (x: unknown) =>
	x instanceof Y.XmlElement && ['paragraph', 'heading'].includes(x.nodeName);
let [views, read] = [0, 0];
/** A note that two people have open. */
function note(r: () => number, body: JSONContent[]): Both {
	const waiting: [to: number, update: Uint8Array][] = [];
	let on = true;
	const lost = ['', ''];
	const loose = new Set<string>();
	const both = [1, 2].map((id) => {
		const doc = new Y.Doc();
		doc.clientID = id * 1000 + Math.floor(r() * 1000);
		// Before the editor hears of it, which makes one of them.
		doc.on('beforeObserverCalls', () => {
			for (const c of unique(twice(doc.getXmlFragment(FRAGMENT)))) loose.add(c);
		});
		return headless(doc);
	});
	const pass = () => {
		while (on && waiting.length) {
			const [to, update] = waiting.shift()!;
			for (const l of receive(both[to].doc, update, 'heard')) lost[to] += l.text;
		}
	};
	both.forEach((h, i) =>
		h.doc.on('update', (u: Uint8Array, origin: unknown) => {
			if (origin === 'heard') return;
			waiting.push([1 - i, u]);
			pass();
		})
	);
	both[0].editor.commands.setContent({ type: 'doc', content: body });
	const said = (doc: Y.Doc) =>
		JSON.stringify(yXmlFragmentToProsemirrorJSON(doc.getXmlFragment(FRAGMENT)));
	return {
		sides: both.map((h, i): Writing => ({
			editor: h.editor,
			press: (key, quiet) => (quiet ? unsaid(h.editor, () => h.press(key)) : h.press(key)),
			boundary: () => h.undo.stopCapturing(),
			undo: () => void h.press('Mod-z'),
			redo: () => void h.press('Mod-y'),
			lost: () => lost[i]
		})) as [Writing, Writing],
		loose: () => loose,
		untouched: () =>
			[...both[0].doc.getXmlFragment(FRAGMENT).createTreeWalker(isLine)].map(
				(line) => !(line as Y.XmlElement).length
			),
		markdown(change, meanwhile) {
			const { doc, editor } = both[0];
			const copy = new MarkdownCopy(doc, editor.schema);
			on = false;
			meanwhile();
			const md = editor.getMarkdown();
			const again = new Y.Doc();
			new MarkdownCopy(again, editor.schema).write(editor.markdown!.parse(md));
			const reads = said(again) === said(doc);
			if (reads) read++;
			views++;
			copy.write(editor.markdown!.parse(change(md, reads)));
			copy.destroy();
			on = true;
			pass();
		},
		online(to) {
			on = to;
			pass();
		},
		differ() {
			const [one, other] = both.map((h) => h.doc.getXmlFragment(FRAGMENT).toString());
			if (one !== other) return `two documents: ${one} and ${other}`;
			const [a, b] = both.map((h) => JSON.stringify(h.editor.getJSON()));
			return a === b ? null : `two notes: ${a} and ${b}`;
		},
		close: () => both.forEach((h) => h.close())
	};
}

const seconds = Number(process.env.LIST_SECONDS ?? 0);
const from = Number(process.env.LIST_FROM ?? 1);

describe('lines and lists', () => {
	it.each([
		['one person writes, undoes and does again', true, start, 8],
		['two people write in at once', false, start, 12],
		['two people write in at once, in a long note that repeats itself', false, long, [20, 25, 35]]
	] as const)(
		'that %s keep every word once, and none goes past another',
		async (name, alone, body, usual) => {
			const until = performance.now() + seconds * 1000;
			// Seeds that once went wrong are run again.
			const seeds =
				typeof usual === 'number' ? Array.from({ length: usual }, (_, i) => i + 1) : usual;
			let runs = 0;
			let loose = 0;
			const failed: string[] = [];
			for (; seconds ? performance.now() < until : runs < seeds.length; runs++) {
				const seed = seconds ? from + runs : seeds[runs];
				const r = random(seed);
				const both = note(r, body(r));
				const wrong = listRun(both, r, alone, body === long ? 6 : 12);
				if (wrong) failed.push(`run ${seed}: ${wrong}`);
				if (both.loose().size) loose++;
				both.close();
				// What the editors left for later is done, and lets go of them.
				await new Promise((done) => setTimeout(done));
			}
			if (seconds) {
				console.log(`${name}: ${runs} runs from ${from}, ${failed.length} failed`);
				console.log(
					`${loose} with a line begun by two; ${read} of ${views} Markdown views read as they are`
				);
			}
			views = read = 0;
			expect(failed.slice(0, 3).join('\n\n')).toBe('');
		},
		3 * seconds * 1000 + 60_000
	);
});
