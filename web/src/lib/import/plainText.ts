// Plain text as paragraphs. Some programs write a paragraph on one long line,
// others break its lines at a width and leave an empty line, or set in the
// next one's first line: which of these a file does shows in its lines.
import type { JSONContent } from '@tiptap/core';
import { cleanText } from './common';
import { br, paragraph, text } from './nodes';

/** Lines broken at a width are near this long, in characters. */
const NARROW = 45;
const WIDE = 100;

export function readText(source: string): JSONContent[] {
	const lines = cleanText(source)
		.split('\n')
		.map((l) => l.trimEnd());
	const groups: string[][] = [[]];
	const out: JSONContent[] = [];
	for (const l of lines) {
		if (l.trim()) groups.at(-1)!.push(l);
		else if (groups.at(-1)!.length) groups.push([]);
	}
	if (!groups.at(-1)!.length) groups.pop();
	const count = groups.reduce((n, g) => n + g.length, 0);
	// The lines before a paragraph's last tell how wide it was broken.
	const inner = groups.flatMap((g) => g.slice(0, -1));
	const wrapped =
		inner.length > 0 &&
		inner.filter((l) => l.length >= NARROW && l.length <= WIDE).length > inner.length * 0.6 &&
		// Lines that nearly all end a sentence are paragraphs, if short ones.
		inner.filter((l) => /[.!?\u2026]["'\u201d\u2019)]?$/.test(l)).length < inner.length * 0.6 &&
		groups.every((g) => g.every((l) => l.length <= WIDE * 2));
	const apart = groups.length > 1 && (wrapped || groups.length > count * 0.3);

	const say = (some: string[]) => {
		const parts = some.map((l) => l.trim().replace(/\s+/g, ' '));
		const content: JSONContent[] = wrapped
			? [text(parts.join(' '))]
			: parts.flatMap((s, i) => (i ? [br(), text(s)] : [text(s)]));
		out.push(paragraph(content));
	};
	for (const g of groups) {
		if (!apart && !wrapped) {
			for (const l of g) say([l]);
			continue;
		}
		// A line set in from the ones around it begins a paragraph.
		let from = 0;
		if (wrapped)
			for (let k = from + 1; k < g.length; k++)
				if (/^\s/.test(g[k]) && !/^\s/.test(g[k + 1] ?? '')) {
					say(g.slice(from, k));
					from = k;
				}
		say(g.slice(from));
	}
	return out;
}
