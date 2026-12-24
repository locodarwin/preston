// What Obsidian, Joplin and others write in Markdown that Markdown doesn't have, as this app
// writes it: ==marked== words, $math$, boxes of more kinds, and the names of paragraphs.

/** The boxes there are elsewhere, by those there are here. */
const BOXES: Record<string, string> = {
	info: 'note',
	abstract: 'note',
	summary: 'note',
	tldr: 'note',
	todo: 'note',
	example: 'note',
	quote: 'note',
	cite: 'note',
	hint: 'tip',
	success: 'tip',
	check: 'tip',
	done: 'tip',
	question: 'important',
	help: 'important',
	faq: 'important',
	attention: 'warning',
	danger: 'caution',
	error: 'caution',
	bug: 'caution',
	failure: 'caution',
	fail: 'caution',
	missing: 'caution'
};
const OWN = ['note', 'tip', 'important', 'warning', 'caution'];
const BOX = /^((?: {0,3}>)+) ?\[!([\w -]{1,40})\][+-]?[ \t]*(.*)$/;

/** Math in a line. "$5 and $6" is none: what is between has no space at its ends, and no digit comes after. */
const MATH = /(?<![\\$\w])\$(?![\s$])((?:[^$`\\\n]|\\.){1,500}?)(?<!\s)\$(?![\d$])/g;
const MARKED = /(?<!=)==(?![=\s])([^=\n]{1,1000}?)(?<!\s)==(?!=)/g;

/** A line's words changed, and the code in it left alone. */
const outsideCode = (line: string, change: (words: string) => string) =>
	line.includes('`')
		? line
				.split(/(`+[^`]*`+)/)
				.map((s, i) => (i % 2 ? s : change(s)))
				.join('')
		: change(line);

export function ownWays(source: string): string {
	if (!/[$^]|==|\[!/.test(source)) return source;
	const out: string[] = [];
	const lines = source.split('\n');
	let fence: string | null = null;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const f = /^[\s>]*(`{3,}|~{3,})/.exec(line)?.[1];
		if (f && fence === null) fence = f;
		else if (f && fence !== null && f[0] === fence[0] && f.length >= fence.length) fence = null;
		if (f || fence !== null) {
			out.push(line);
			continue;
		}
		const open = /^([\s>]*)\$\$(.*)$/.exec(line);
		if (open) {
			const [, before, rest] = open;
			const said = [rest];
			let end = i;
			const isShut = () => /\$\$\s*$/.test(said.at(-1)!);
			while (!isShut() && end + 1 < lines.length && end - i < 200) said.push(lines[++end]);
			if (isShut()) {
				const math = said.join('\n').replace(/\$\$\s*$/, '');
				const inside = math
					.split('\n')
					.map((l, n) => (n && l.startsWith(before) ? l.slice(before.length) : l))
					.join('\n')
					.trim();
				// Two formulas in one line, or words after one, are read as they are.
				if (inside && !inside.includes('$$')) {
					out.push(...['```math', ...inside.split('\n'), '```'].map((l) => before + l));
					i = end;
					continue;
				}
			}
		}
		const box = BOX.exec(line);
		if (box) {
			const [, before, kind, title] = box;
			const own = kind.toLowerCase();
			out.push(`${before} [!${(OWN.includes(own) ? own : (BOXES[own] ?? 'note')).toUpperCase()}]`);
			// A box here has no name of its own: it is the box's first line.
			if (title.trim()) out.push(`${before} **${title.trim().replace(/\*\*/g, '')}**`, before);
			continue;
		}
		out.push(
			outsideCode(line, (s) =>
				s
					.replace(MATH, (_, math) => `$\`${math}\`$`)
					.replace(MARKED, '<mark data-color="yellow">$1</mark>')
			).replace(/(\S)[ \t]+\^[a-z0-9]+(?:-[a-z0-9]+)*[ \t]*$/i, '$1')
		);
	}
	return out.join('\n');
}
