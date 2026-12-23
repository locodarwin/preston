// A book as plain text: words alone, with a blank line between paragraphs.
import type { Book } from '../book/types';
import {
	byLink,
	CALLOUT_NAMES,
	isBlank,
	type Block,
	type Inline,
	type ListItem,
	type TaskItem
} from './body';
import { Job, type ExportResult, type JobOptions } from './job';
import { writeNumber } from './labels';
import { safeName } from './names';
import { joined, readingOrder, readPieces, type OrderOptions } from './order';
import { altOf } from './pictures';

export interface TextOptions extends OrderOptions, JobOptions {
	/** The width to wrap lines at, or 0 to leave each paragraph on one line. */
	wrap?: number;
}

export const TEXT_MIME = 'text/plain;charset=utf-8';

// Letters two columns wide, that a line may also end after, and marks with no width.
const WIDE =
	/[\u1100-\u115f\u2e80-\u303e\u3041-\uacff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]|\p{Script=Hangul}|\p{Extended_Pictographic}|[\u{20000}-\u{3fffd}]/u;
const NO_WIDTH = /[\p{Mn}\p{Me}\p{Cf}]/u;
// Closing marks that may not begin a line in Chinese and Japanese.
const CLOSING = /^[、。，．・：；？！）」』】〕》〉…ー]/;
const ASCII = /^[\u0020-\u007e]*$/;

export function textWidth(text: string): number {
	if (ASCII.test(text)) return text.length;
	let width = 0;
	for (const c of text) width += NO_WIDTH.test(c) ? 0 : WIDE.test(c) ? 2 : 1;
	return width;
}

/** One line cut into lines no wider than `width`, at spaces or between wide letters. */
export function wrapLine(line: string, width: number): string[] {
	if (!(width > 0) || textWidth(line) <= width) return [line];
	const pieces: { text: string; space: boolean }[] = [];
	for (const word of line.split(/[ \t]+/)) {
		let space = pieces.length > 0;
		// Only between the letters of scripts written without spaces.
		for (const piece of ASCII.test(word)
			? [word]
			: word.split(/(?<=[\u2e80-\u9fff\uff00-\uff60])/u)) {
			const last = pieces[pieces.length - 1];
			if (!space && last && CLOSING.test(piece)) last.text += piece;
			else pieces.push({ text: piece, space });
			space = false;
		}
	}
	const out: string[] = [];
	let now = '';
	let used = 0;
	for (const { text, space } of pieces) {
		const wide = textWidth(text);
		if (used && used + (space ? 1 : 0) + wide > width) {
			out.push(now);
			now = '';
			used = 0;
		}
		if (space && used) {
			now += ' ';
			used++;
		}
		now += text;
		used += wide;
	}
	out.push(now);
	return out;
}

class TextWriter {
	where = '';
	constructor(
		private job: Job,
		private wrap: number,
		readonly separator: string
	) {}

	/** Lines of words, wrapped, with the first starting one way and the rest another. */
	private lines(text: string, first: string, rest: string): string[] {
		const room = this.wrap ? Math.max(20, this.wrap - textWidth(rest)) : 0;
		return text
			.split('\n')
			.flatMap((line) => wrapLine(line.trimEnd(), room))
			.map((line, i) => `${i ? rest : first}${line}`.trimEnd());
	}

	center(text: string): string {
		const space = this.wrap ? Math.floor((this.wrap - textWidth(text)) / 2) : 0;
		return ' '.repeat(Math.max(0, space)) + text;
	}

	private words(content: Inline[]): string {
		return byLink(content)
			.map(({ href, nodes }) => {
				const text = nodes
					.map((n) => {
						if (n.type === 'text') return n.text;
						if (n.type === 'hardBreak') return '\n';
						this.job.notices.add(
							'left-out',
							this.where,
							'A picture was left out: plain text has none.'
						);
						const said = n.attrs.caption ?? altOf(n);
						return said ? `[${said}]` : '';
					})
					.join('');
				if (!href || !text.trim()) return text;
				// An address is given after its words, unless they are the address.
				const same = (s: string) => s.replace(/^(https?:\/\/|mailto:|tel:)|\/$/gi, '');
				return same(text.trim()) === same(href)
					? text
					: `${text} (${href.replace(/^(mailto|tel):/, '')})`;
			})
			.join('');
	}

	/** Blocks as lines, a blank one between each, set in by `first` and then `rest`. */
	blocks(blocks: Block[], first = '', rest = '', close = false): string[] {
		const out: string[] = [];
		for (const block of blocks) {
			const lines = this.block(block, out.length ? rest : first, rest);
			if (!lines) continue;
			if (out.length && !close) out.push(rest.trimEnd());
			out.push(...lines);
		}
		return out;
	}

	private block(block: Block, first: string, rest: string): string[] | null {
		switch (block.type) {
			case 'paragraph': {
				if (isBlank(block)) return [''];
				const text = this.words(block.content);
				return text.trim() ? this.lines(text, first, rest) : null;
			}
			case 'heading': {
				const text = this.words(block.content);
				return text.trim() ? this.lines(text, first, rest) : null;
			}
			case 'codeBlock':
				// Its lines are kept as they are, however wide.
				return block.content
					.map((t) => t.text)
					.join('')
					.split('\n')
					.map((line, i) => `${i ? rest : first}    ${line}`.trimEnd());
			case 'blockquote':
				return this.blocks(block.content, `${first}    `, `${rest}    `);
			case 'callout':
				return [
					`${first}${CALLOUT_NAMES[block.attrs.kind]}:`,
					...this.blocks(block.content, `${rest}    `, `${rest}    `)
				];
			case 'fold': {
				const [title, ...body] = block.content;
				const words = title.type === 'foldTitle' ? title.content.map((t) => t.text).join('') : '';
				if (!words) return this.blocks(body, first, rest);
				return [...this.lines(words, first, rest), '', ...this.blocks(body, rest, rest)];
			}
			case 'bulletList':
				return this.items(block.content, first, rest, () => '- ');
			case 'taskList':
				return this.items(block.content, first, rest, (item) =>
					(item as TaskItem).attrs.checked ? '[x] ' : '[ ] '
				);
			case 'orderedList': {
				const { start, type } = block.attrs;
				return this.items(block.content, first, rest, (_, i) => `${ordinal(start + i, type)}. `);
			}
			case 'horizontalRule':
				return [this.center(this.separator)];
			case 'columns':
				return this.blocks(
					block.content.flatMap((c) => c.content),
					first,
					rest
				);
			case 'table': {
				const rows = block.content.map((row) =>
					row.content
						.map((cell) => this.blocks(cell.content).join(' ').replace(/\s+/g, ' ').trim())
						.join(' | ')
				);
				return rows.map((row, i) => `${i ? rest : first}${row}`.trimEnd());
			}
			case 'foldTitle':
			case 'pageStyle':
				return null;
		}
	}

	private items(
		items: (ListItem | TaskItem)[],
		first: string,
		rest: string,
		mark: (item: ListItem | TaskItem, i: number) => string
	): string[] {
		return items.flatMap((item, i) => {
			const m = mark(item, i);
			return this.blocks(item.content, (i ? rest : first) + m, rest + ' '.repeat(m.length), true);
		});
	}
}

/** An item's number as its list writes it. */
function ordinal(n: number, type: string | null): string {
	if (n < 1 || !type) return String(n);
	if (/i/i.test(type)) {
		const roman = writeNumber(n, 'roman');
		return type === 'i' ? roman.toLowerCase() : roman;
	}
	let out = '';
	for (let left = n; left > 0; left = Math.floor((left - 1) / 26))
		out = String.fromCharCode(65 + ((left - 1) % 26)) + out;
	return type === 'a' ? out.toLowerCase() : out;
}

export async function exportText(book: Book, options: TextOptions = {}): Promise<ExportResult> {
	const job = new Job(options);
	const order = readingOrder(book, options, job.notices);
	const wrap = Number.isFinite(options.wrap) ? Math.max(0, Math.floor(options.wrap!)) : 0;
	const writer = new TextWriter(job, wrap, order.separator);
	const pages: string[] = [];
	for (const [i, item] of order.items.entries()) {
		await job.step(i / order.items.length);
		const out: string[] = [];
		if (item.kind === 'contents') {
			out.push(item.title, '');
			for (const { name, depth, role } of order.items)
				if (name && !['title-page', 'contents', 'dedication', 'epigraph'].includes(role))
					out.push(`${'    '.repeat(depth)}${name}`);
			pages.push(out.join('\n'));
			continue;
		}
		const heading = joined(item.label, item.title);
		if (heading) out.push(...wrapLine(heading, wrap));
		for (const piece of readPieces(item, job.notices)) {
			writer.where = piece.where;
			const separator = writer.center(order.separator);
			if (piece.separated) out.push('', ...(separator ? [separator] : []));
			if (piece.title) out.push(...(out.length ? ['', ''] : []), piece.title);
			if (out.length) out.push('');
			out.push(...writer.blocks(piece.blocks));
		}
		if (item.kind === 'title-page' && !out.length) {
			const { title, subtitle, author, series } = order;
			const from = series ? [series.name, series.number].filter(Boolean).join(', ') : '';
			out.push(...[title, subtitle, author, from].filter(Boolean));
		}
		const text = out.join('\n').trimEnd();
		if (text) pages.push(text);
	}
	await job.step(1);
	const bytes = new TextEncoder().encode(`${pages.join('\n\n\n')}\n`);
	return {
		name: `${safeName(order.title)}.txt`,
		mime: TEXT_MIME,
		bytes,
		notices: job.notices.list()
	};
}
