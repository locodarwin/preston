// The book's outline as the page needs it: what each heading says, which
// sections have a place for text, and counts rolled up from scenes to
// chapters, parts and the book. Pure, and separate from the editor.
import { ROLE_NAMES } from '../book/names';
import { treeOf, type SectionNode } from '../book/tree';
import type { SectionKind, SectionRole } from '../book/types';
import { NUMBER_STYLES, writeNumber, type NumberStyle } from '../book/writeNumber';
import type { SectionRow } from './source';
import { NONE, type Count } from './words';

export { NUMBER_STYLES, writeNumber, type NumberStyle };

/** A section with what its place in the book makes of it. */
export interface Placed {
	row: SectionRow;
	depth: number;
	parentId: string | null;
	/** Has sections of its own inside it. */
	holds: boolean;
	/** Left out of the finished book, itself or by what it is in. */
	excluded: boolean;
	/** Its number, or null when it takes none. */
	number: number | null;
}

/**
 * The sections in reading order, with their numbers. Chapters count through
 * the whole book and parts apart from them. A prologue, an interlude, an
 * epilogue or any chapter with a role stands outside the count, and so does
 * what is left out of the book.
 */
export function place(rows: readonly SectionRow[]): Placed[] {
	const out: Placed[] = [];
	const next = { part: 1, chapter: 1 };
	const walk = (nodes: SectionNode<SectionRow>[], excluded: boolean, parentId: string | null) => {
		for (const n of nodes) {
			const s = n.section;
			const left = excluded || !s.included;
			const counts = (s.kind === 'part' || s.kind === 'chapter') && s.numbered && !s.role && !left;
			out.push({
				row: s,
				depth: n.depth,
				parentId,
				holds: n.children.length > 0,
				excluded: left,
				number: counts ? next[s.kind as 'part' | 'chapter']++ : null
			});
			walk(n.children, left, s.id);
		}
	};
	walk(treeOf([...rows]), false, null);
	return out;
}

/** One heading on the page. */
export interface Heading {
	id: string;
	kind: SectionKind;
	role: SectionRole;
	/** The line above the title: "Chapter Three", "Prologue". */
	label: string;
	title: string;
	/** 1 for a part, 2 for a chapter or a page of front or back matter, 3 for a scene. */
	level: 1 | 2 | 3;
	excluded: boolean;
}

/** A section as the page draws it: a place for text, under these headings. */
export interface Row {
	id: string;
	headings: Heading[];
	/** The mark between two scenes goes above it. */
	separator: boolean;
	excluded: boolean;
}

export interface HeadingStyle {
	numbers: NumberStyle;
	/** Shows scenes' titles above them. */
	sceneTitles: boolean;
	language: string;
}

export function headingOf(p: Placed, style: HeadingStyle): Heading {
	const { row, number } = p;
	const title = row.title.trim();
	const numeral = number === null ? '' : writeNumber(number, style.numbers, style.language);
	let label = '';
	if (row.role) label = ROLE_NAMES[row.role];
	else if (row.kind === 'part' && numeral) label = `Part ${numeral}`;
	else if (row.kind === 'chapter' && numeral) label = `Chapter ${numeral}`;
	return {
		id: row.id,
		kind: row.kind,
		role: row.role,
		label: label.toLowerCase() === title.toLowerCase() ? '' : label,
		title,
		level: row.kind === 'part' ? 1 : row.kind === 'scene' ? 3 : 2,
		excluded: p.excluded
	};
}

/**
 * What the page shows, top to bottom. Every section has a place for text but
 * one that only holds others (a part of chapters, a chapter of scenes): its
 * heading goes above the first text inside it. hasText says whether such a
 * section has words of its own all the same, which are never hidden.
 */
export function layOut(
	placed: Placed[],
	style: HeadingStyle,
	hasText: (id: string) => boolean
): Row[] {
	const rows: Row[] = [];
	let waiting: Heading[] = [];
	for (const p of placed) {
		const { row } = p;
		const heading = headingOf(p, style);
		if (p.holds && !hasText(row.id)) {
			waiting.push(heading);
			continue;
		}
		const headings = waiting;
		waiting = [];
		const isScene = row.kind === 'scene';
		const separator = isScene && !headings.length && rows.length > 0;
		if (!isScene || (style.sceneTitles && heading.title)) headings.push(heading);
		rows.push({ id: row.id, headings, separator, excluded: p.excluded });
	}
	return rows;
}

/**
 * Counts, rolled up. Setting one section's own count adds the difference to
 * what holds it and to nothing else. What is left out of the book, and front
 * and back matter, keep counts of their own that go no further up.
 */
export class Counts {
	#own = new Map<string, Count>();
	#total = new Map<string, Count>();
	#up = new Map<string, string | null>();
	#stops = new Set<string>();
	/** The words of the book itself. */
	book: Count = NONE;

	/** Takes a new outline; the sections' own counts stay. */
	setOutline(placed: Placed[]) {
		this.#up = new Map(placed.map((p) => [p.row.id, p.parentId]));
		this.#stops = new Set(
			placed.filter((p) => !p.row.included || p.row.kind === 'matter').map((p) => p.row.id)
		);
		for (const id of this.#own.keys()) if (!this.#up.has(id)) this.#own.delete(id);
		this.#total = new Map();
		this.book = NONE;
		for (const [id, c] of this.#own) this.#add(id, c.words, c.chars);
	}

	#add(id: string, words: number, chars: number) {
		for (let at: string | null | undefined = id; at; at = this.#up.get(at)) {
			const t = this.#total.get(at) ?? NONE;
			this.#total.set(at, { words: t.words + words, chars: t.chars + chars });
			if (this.#stops.has(at)) return;
		}
		this.book = { words: this.book.words + words, chars: this.book.chars + chars };
	}

	/** Sets the count of a section's own text. True when it changed anything. */
	set(id: string, c: Count): boolean {
		const was = this.#own.get(id) ?? NONE;
		this.#own.set(id, c);
		if (was.words === c.words && was.chars === c.chars) return false;
		if (this.#up.has(id)) this.#add(id, c.words - was.words, c.chars - was.chars);
		return true;
	}

	/** A section with everything in it. */
	of(id: string): Count {
		return this.#total.get(id) ?? NONE;
	}

	/** Every section counted so far, with the words of its own text. */
	*words(): Iterable<[string, number]> {
		for (const [id, c] of this.#own) yield [id, c.words];
	}

	/** A section's own text alone. */
	own(id: string): Count {
		return this.#own.get(id) ?? NONE;
	}
}
