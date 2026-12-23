// Plain text as paragraphs. Some programs write a paragraph on one long line,
// others break its lines at a width and leave an empty line, or set in the
// next one's first line: which of these a file does shows in its lines.
import type { JSONContent } from '@tiptap/core';
import { cleanText } from './common';
import { isHeadingLine } from './headings';
import { block, lineBlock, type Block } from './manuscript';
import { br, paragraph, text } from './nodes';

/** Lines broken at a width are near this long, in characters. */
const NARROW = 45;
const WIDE = 100;

export function readText(source: string): Block[] {
	const lines = cleanText(source)
		.split('\n')
		.map((l) => l.trimEnd());
	const groups: string[][] = [[]];
	/** How many empty lines came before each group. */
	const gaps: number[] = [0];
	const out: Block[] = [];
	for (const l of lines) {
		if (l.trim()) groups.at(-1)!.push(l);
		else if (groups.at(-1)!.length) {
			groups.push([]);
			gaps.push(1);
		} else gaps[gaps.length - 1]++;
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
	/** An empty line between paragraphs says nothing where every one has it. */
	const usual = apart ? gaps.slice(1, groups.length).reduce((a, b) => Math.min(a, b)) : 0;

	const say = (some: string[]) => {
		const parts = some.map((l) => l.trim().replace(/\s+/g, ' '));
		const content: JSONContent[] = wrapped
			? [text(parts.join(' '))]
			: parts.flatMap((s, i) => (i ? [br(), text(s)] : [text(s)]));
		// Set far in from the side: a line somebody centered.
		const centered = some.every((l) => /^(?:\s{8,}|\t{2,})/.test(l));
		out.push(lineBlock(paragraph(content), centered));
	};
	groups.forEach((g, i) => {
		if (i && gaps[i] > usual) out.push(block('blank'));
		if (!apart && !wrapped) {
			for (const l of g) say([l]);
			return;
		}
		// A line set in from the ones around it begins a paragraph.
		let from = 0;
		while (wrapped && from < g.length - 1 && isHeadingLine(g[from].trim(), true)) {
			say([g[from]]);
			from++;
		}
		if (wrapped)
			for (let k = from + 1; k < g.length; k++)
				if (/^\s/.test(g[k]) && !/^\s/.test(g[k + 1] ?? '')) {
					say(g.slice(from, k));
					from = k;
				}
		say(g.slice(from));
	});
	return out;
}
