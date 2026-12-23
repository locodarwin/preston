// A manuscript read from a file, and how it is cut into parts, chapters and
// scenes. Reading a file is the slow half and is done once; cutting it is
// quick, so a person can try other choices and see the book again at once.
// A manuscript is plain data, so a worker can read it and the page cut it.
import type { JSONContent } from '@tiptap/core';
import type {
	BookFile,
	BookSection,
	ImportedBook,
	Notice,
	SectionKind,
	SectionRole
} from '../book/types';
import type { WordMark } from '../export/wordMarks';
import { uuid } from '../uuid';
import { MAX_TITLE, Notices } from './common';
import { bareNumber, isBreakLine, isHeadingLine, readHeading, type Named } from './headings';
import { docOf, paragraph, plain, rule, text, tidy } from './nodes';
import { usedFiles } from './used';

export interface Note {
	n: number;
	blocks: JSONContent[];
}

export interface Block {
	/**
	 * What it is: text (a paragraph, list, table and so on), a heading, the
	 * book's title, a scene break, an empty line, the start of a new page, or
	 * the start of a folder or file of a manuscript kept in many. A mark holds
	 * nothing itself: it says what begins after it (`mark`).
	 */
	type: 'text' | 'heading' | 'title' | 'break' | 'blank' | 'page' | 'folder' | 'file' | 'mark';
	/** What goes in a body for it; null for what holds nothing. */
	node: JSONContent | null;
	/** Its words, for a heading, a break, a folder or file, and any line short enough to be a heading. */
	text: string;
	/** A heading's level, or how deep a folder or file is. */
	level: number;
	/** Centered, or all bold: a line that stands apart. */
	apart: boolean;
	/** A heading that the word processor numbers itself. */
	numbered: boolean;
	/** The footnotes in it. */
	notes: Note[];
	/** What a Word file made by this app says of it, with the title it had there. */
	mark: (WordMark & { title: string }) | null;
	/** An export wrote it by itself and nobody has changed it, so it is not part of the book. */
	own: boolean;
}

export const block = (type: Block['type'], more: Partial<Block> = {}): Block => ({
	type,
	node: null,
	text: '',
	level: 0,
	apart: false,
	numbered: false,
	notes: [],
	mark: null,
	own: false,
	...more
});

/** How a manuscript is cut. A level is a heading level, 1 to 6; null is none. */
export interface SplitChoices {
	part: number | null;
	chapter: number | null;
	scene: number | null;
	/** Lines such as "Chapter Three" and "Prologue" begin chapters and parts, though typed as any other. */
	lines: boolean;
	/** Lines such as *** and # begin scenes. */
	breaks: boolean;
	/** An empty line begins a scene. */
	blankLines: boolean;
	/** A new page begins a chapter. */
	pages: boolean;
	folders: 'part' | 'chapter' | null;
	files: 'chapter' | 'scene' | null;
	/**
	 * The file was made by this app and says itself what its sections are. For
	 * Markdown (Manuscript.sections) none of the rest applies then. For Word it
	 * does, to what was added since. Only true in `suggested` for such a file,
	 * so only then is it a choice to offer.
	 */
	asWritten: boolean;
}

export interface Manuscript {
	title: string;
	author: string;
	blocks: Block[];
	files: BookFile[];
	/** The book's sections, when the files name them, as this app's own Markdown does. */
	sections: BookSection[] | null;
	notices: Notice[];
	/** The choices that suit it best. */
	suggested: SplitChoices;
	/** What there is to cut by, for a person choosing. */
	found: Found;
}

export interface Found {
	/** How many headings there are of each level, by level. */
	headings: Record<number, number>;
	lines: number;
	breaks: number;
	blankLines: number;
	pages: number;
	folders: number;
	files: number;
}

/** The numbers standing alone on lines, 1 and up in order, that head chapters without a word. */
function numberLines(blocks: Block[]): Set<number> {
	const out = new Set<number>();
	let next = 1;
	blocks.forEach((b, i) => {
		if (b.type !== 'text' || !b.text || b.text.length > 12 || !/^[\dA-Za-z -]+\.?$/.test(b.text))
			return;
		const found = bareNumber(b.text);
		if (found?.number !== next || found.title) return;
		// One set apart, or with nothing just before it.
		if (!b.apart && i > 0 && blocks[i - 1].type === 'text') return;
		out.add(i);
		next++;
	});
	return out.size > 1 ? out : new Set();
}

const isLine = (b: Block) => b.type === 'text' && b.text !== '' && isHeadingLine(b.text, b.apart);

/** Empty lines with text on both sides, which could part scenes. */
function blankLines(blocks: Block[]): number {
	let n = 0;
	for (let i = 1; i + 1 < blocks.length; i++)
		if (blocks[i].type === 'blank' && blocks[i - 1].type === 'text') {
			while (blocks[i + 1]?.type === 'blank') i++;
			if (blocks[i + 1]?.type === 'text') n++;
		}
	return n;
}

/** Marks that begin no section. */
const NO_SECTION: ReadonlySet<string> = new Set(['made', 'line', 'end', 'rule']);

/** What there is in a manuscript to cut it by, and how it is best cut. */
export function study(blocks: Block[]): { found: Found; suggested: SplitChoices } {
	const headings: Record<number, number> = {};
	const named: Record<
		number,
		Record<'part' | 'chapter' | 'scene' | 'matter' | 'none', number>
	> = {};
	const found: Found = {
		headings,
		lines: numberLines(blocks).size,
		breaks: 0,
		blankLines: blankLines(blocks),
		pages: 0,
		folders: 0,
		files: 0
	};
	let texts = 0;
	const folders: Named[] = [];
	const files: Named[] = [];
	let nested = false;
	for (const b of blocks) {
		if (b.type === 'text') texts++;
		if (b.type === 'heading') {
			headings[b.level] = (headings[b.level] ?? 0) + 1;
			named[b.level] ??= { part: 0, chapter: 0, scene: 0, matter: 0, none: 0 };
			const said = b.mark?.kind;
			const known = said === 'part' || said === 'chapter' || said === 'scene' || said === 'matter';
			named[b.level][known ? said : (readHeading(b.text).kind ?? 'none')]++;
		} else if (b.type === 'break') found.breaks++;
		else if (b.type === 'page') found.pages++;
		else if (b.type === 'folder') {
			folders.push(readHeading(b.text));
			nested ||= b.level > 1;
		} else if (b.type === 'file') files.push(readHeading(b.text));
		else if (isLine(b)) found.lines++;
	}
	found.folders = folders.length;
	found.files = files.length;

	const levels = Object.keys(headings).map(Number).sort();
	const says = (kind: 'part' | 'chapter' | 'scene') =>
		levels.filter((l) => named[l][kind] > 0).sort((a, b) => named[b][kind] - named[a][kind])[0] ??
		null;
	let chapter: number | null = says('chapter');
	let part: number | null = says('part');
	if (part !== null && part === chapter) part = null;
	if (part !== null && chapter === null) chapter = levels.find((l) => l > part!) ?? null;
	if (chapter === null && part === null && levels.length) {
		// Headings that say neither: the highest is chapters, unless there are
		// fewer of them and each goes straight on to one below it.
		const [first, second] = levels;
		chapter = first;
		if (second !== undefined && headings[second] > headings[first]) {
			const straight = blocks.filter((b, i) => {
				if (b.type !== 'heading' || b.level !== first) return false;
				const next = blocks
					.slice(i + 1, i + 6)
					.find((x) => x.type !== 'blank' && x.type !== 'page');
				return next?.type === 'heading' && next.level === second;
			}).length;
			if (straight === headings[first]) {
				// Only one of them at all is more likely the book's own title.
				part = headings[first] > 1 ? first : null;
				chapter = second;
			}
		}
	}
	const scene = says('scene');
	const own = chapter === null ? 0 : headings[chapter];
	const lines = found.lines > 0 && found.lines > own;
	if (lines && own < 2) chapter = null;
	if (lines && part !== null && named[part].part === 0) part = null;

	const many = files.length > 1;
	// Folders in folders are the chapters of parts.
	const chapterFolders = nested || folders.some((f) => f.kind === 'chapter');
	const sceneFiles = chapterFolders || files.some((f) => f.kind === 'scene');
	// Files that each hold chapters of their own are only a way to keep them.
	const inside = many && chapter !== null && named[chapter].chapter > files.length;
	const marked = blocks.some((b) => b.mark && !NO_SECTION.has(b.mark.kind));
	return {
		found,
		suggested: {
			part: many ? null : part,
			chapter: many && !inside ? null : chapter,
			scene: scene === chapter ? null : scene,
			lines: (many && !inside) || marked ? false : lines,
			breaks: true,
			// Empty lines that part most paragraphs are only how it was typed.
			blankLines:
				!marked && found.breaks === 0 && found.blankLines > 0 && found.blankLines < texts * 0.2,
			pages: !marked && !many && !levels.length && !found.lines && found.pages > 1,
			folders: !folders.length ? null : chapterFolders ? 'chapter' : 'part',
			files: !many || inside ? null : sceneFiles ? 'scene' : 'chapter',
			asWritten: marked
		}
	};
}

/** What to call a page that has no heading. */
const FRONT_NAMES: Partial<Record<SectionRole, string>> = {
	'title-page': 'Title page',
	copyright: 'Copyright',
	dedication: 'Dedication',
	epigraph: 'Epigraph',
	'also-by': 'Also by',
	contents: 'Contents'
};

/** What a page before the first chapter is, by its words. */
function frontRole(blocks: Block[], book: string, first: boolean): SectionRole {
	const words = blocks
		.map((b) => (b.node ? plain(b.node) : b.text))
		.join('\n')
		.trim();
	if (/\u00a9|\(c\)|\bcopyright\b|all rights reserved|\bISBN\b/i.test(words)) return 'copyright';
	if (/^(?:also by|other books by|books by)\b/i.test(words)) return 'also-by';
	if (first && blocks.some((b) => b.type === 'title')) return 'title-page';
	if (first && book && words.toLowerCase().includes(book.toLowerCase())) return 'title-page';
	if (words.length < 200 && /^(?:for|to|in (?:loving )?memory of|dedicated to)\b/i.test(words))
		return 'dedication';
	if (words.length < 700 && /(?:^|\n)\s*[\u2014\u2013-]{1,2}\s*\S/.test(words)) return 'epigraph';
	return first && words.length < 600 ? 'title-page' : 'other';
}

const titleOf = (b: Block) => b.text.replace(/\s+/g, ' ').trim();

/**
 * The title of a heading that had none: still none, unless somebody has
 * written one since.
 */
function leftOver(b: Block, { role }: WordMark): string {
	const named = readHeading(b.text);
	if (role) return named.role === role ? '' : titleOf(b);
	return named.kind ? named.title : (bareNumber(b.text)?.title ?? '');
}

/** More text than this before the first chapter is a chapter with no heading. */
const LONG_FRONT = 6000;

const sameWords = (a: string, b: string) =>
	a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase();

/** The book a manuscript makes when cut by these choices. */
export function splitManuscript(m: Manuscript, choices: SplitChoices = m.suggested): ImportedBook {
	if (choices.asWritten && m.sections)
		return {
			title: m.title,
			author: m.author,
			sections: m.sections,
			files: m.files,
			notices: m.notices
		};
	const notices = new Notices();
	for (const n of m.notices) notices.add(n.kind, n.where, n.message, n.count);
	const root: BookSection[] = [];
	const bodies = new Map<BookSection, JSONContent[]>();
	const endNotes = new Map<BookSection, JSONContent[]>();
	let part: BookSection | null = null;
	let chapter: BookSection | null = null;
	let scene: BookSection | null = null;
	/** A scene break was passed: what comes next begins a scene. */
	let broken = false;
	let front: Block[] = [];
	let chapters = 0;
	let parts = 0;
	let pageBreaks = 0;
	/** What the file says of its own sections counts. */
	const marked = choices.asWritten;
	/** The parts open now, each in the one before it. More than one only where a file says so. */
	let within: BookSection[] = [];
	/** The level of heading a section's own text goes under, in a file that says so. */
	let base = 0;
	let madePages = 0;
	/** The page the export made by itself that is being read, and whether anything was on it yet. */
	let made = null as {
		role: SectionRole;
		blocks: Block[];
		begun: boolean;
		/** It starts at a page break, so what came before is on another page. */
		apart: boolean;
	} | null;
	/** Whether the next page before the story is the book's first. */
	let first = true;
	const nowhere = () => !chapter && !part && !scene;

	const section = (kind: SectionKind, title: string, role: SectionRole = '', numbered = false) => {
		const s: BookSection = {
			id: uuid(),
			kind,
			role,
			title,
			numbered,
			included: true,
			body: docOf([]),
			children: []
		};
		bodies.set(s, []);
		if (title.length > MAX_TITLE) {
			s.title = `${title.slice(0, MAX_TITLE - 1).trimEnd()}\u2026`;
			bodies.get(s)!.push(paragraph([text(title)]));
			notices.add('changed', s.title, 'A long title was cut short, and is whole in the text.');
		}
		return s;
	};
	const notes = (s: BookSection, list: Note[]) => {
		if (!list.length) return;
		const all = endNotes.get(s) ?? [];
		for (const note of list) all.push(...numberedNote(note));
		endNotes.set(s, all);
	};

	/** The pages before the first chapter, each a section. */
	const endFront = () => {
		const blocks = front;
		front = [];
		const pages: Block[][] = [[]];
		for (const b of blocks) {
			if (b.type === 'page') pages.push([]);
			else pages.at(-1)!.push(b);
		}
		for (const page of pages) {
			const kept = page.filter((b) => b.type !== 'blank');
			const words = kept.map((b) => (b.node ? plain(b.node) : b.text)).join(' ');
			// The title alone, or with its author, is told by the book itself.
			const told = kept.every(
				(b) =>
					b.text !== '' &&
					(sameWords(b.text, m.title) || sameWords(b.text.replace(/^by\s+/i, ''), m.author))
			);
			if (!kept.length || (first && told && m.title)) continue;
			// One line of a page made here, after a page break somebody put in it.
			if (kept.every((b) => b.own)) {
				madePages++;
				continue;
			}
			const long = words.length > LONG_FRONT;
			const role = long ? '' : frontRole(kept, m.title, first);
			first = false;
			const s = long
				? section('chapter', '')
				: section('matter', FRONT_NAMES[role] ?? 'Front matter', role);
			const body = bodies.get(s)!;
			for (const b of kept) {
				const node = b.node ?? (b.type === 'break' ? rule() : null);
				if (node) body.push(node);
				notes(s, b.notes);
			}
			root.push(s);
		}
	};

	/**
	 * Ends a page the export made by itself. It is left out if that is all it
	 * is, and is a page of the book once anybody has written on it.
	 */
	const endMade = () => {
		if (!made) return;
		const { role } = made;
		const kept = made.blocks.filter((b) => b.type !== 'blank');
		made = null;
		if (!kept.length) return;
		if (kept.every((b) => b.own)) {
			madePages++;
			return;
		}
		if (front.length) endFront();
		first = false;
		// The words of a title page the book has itself, though it was empty, are that page's.
		let page = chapter;
		if (!page || page.kind !== 'matter' || page.role !== role || bodies.get(page)!.length) {
			const name = role ? FRONT_NAMES[role] : 'Cover';
			page = section('matter', name ?? 'Front matter', role === 'title-page' ? role : 'other');
			(part?.children ?? root).push(page);
		}
		for (const b of kept) {
			const node = b.node ?? (b.type === 'break' ? rule() : null);
			if (node) bodies.get(page)!.push(node);
			notes(page, b.notes);
		}
		notices.add(
			'changed',
			page.title,
			'This page was made by the export and has been changed since, so it was brought in too.'
		);
	};

	const open = (kind: 'part' | 'chapter' | 'matter', s: BookSection) => {
		if (front.length) endFront();
		scene = null;
		broken = false;
		base = 0;
		if (kind === 'part') {
			part = s;
			within = [s];
			chapter = null;
			root.push(s);
		} else {
			// The pages at a book's end are not part of its last part.
			if (kind === 'matter') part = null;
			chapter = s;
			(part?.children ?? root).push(s);
		}
	};

	/** A new scene; what the chapter already holds becomes the one before it. */
	const openScene = (title = '') => {
		if (!chapter) return;
		const own = bodies.get(chapter)!;
		if (own.length && !chapter.children.length) {
			const before = section('scene', '');
			bodies.set(before, own);
			bodies.set(chapter, []);
			const had = endNotes.get(chapter);
			if (had) endNotes.set(before, had);
			endNotes.delete(chapter);
			chapter.children.push(before);
		}
		scene = section('scene', title);
		chapter.children.push(scene);
		broken = false;
	};

	const put = (b: Block) => {
		if (nowhere()) {
			front.push(b);
			return;
		}
		let node = b.node ?? (b.type === 'break' ? rule() : null);
		if (!node) return;
		// A heading in a section's text, back at the level it had there.
		if (b.type === 'heading' && base)
			node = { ...node, attrs: { ...node.attrs, level: Math.max(1, b.level - base) } };
		if (broken && chapter && chapter.kind === 'chapter') {
			// A break before anything was written parts nothing.
			if (scene || bodies.get(chapter)!.length) openScene();
			broken = false;
		}
		const to = (scene ?? chapter ?? part)!;
		bodies.get(to)!.push(node);
		notes(to, b.notes);
	};

	/** Begins a part, chapter or page with this heading. */
	const head = (b: Block, as: 'part' | 'chapter', named: Named, subtitle: string) => {
		// A prologue or an epilogue is a chapter, though its heading be a part's.
		const kind = named.kind === 'matter' ? 'matter' : named.role ? 'chapter' : as;
		if (as === 'part') part = null;
		let title = [named.title, subtitle].filter(Boolean).join(named.title ? ': ' : '');
		let numbered = b.numbered;
		if (named.number !== null) {
			// A number the book would give it anyway is the book's to give. Any other stays.
			const next = kind === 'part' ? parts + 1 : chapters + 1;
			if (named.number === next) numbered = true;
			else
				title = [
					b.text
						.replace(/\s*\n\s*/g, ': ')
						.replace(/\s+/g, ' ')
						.trim(),
					subtitle
				]
					.filter(Boolean)
					.join(': ');
		}
		if (kind === 'matter') numbered = false;
		if (numbered) {
			if (kind === 'part') parts++;
			else chapters++;
		}
		const s = section(kind, title, named.role, numbered);
		open(kind, s);
		notes(s, b.notes);
	};

	/** Begins what a mark says begins here. False where the text no longer fits it. */
	const follow = (b: Block, mark: NonNullable<Block['mark']>): boolean => {
		if (mark.kind === 'made') {
			made = { role: mark.role, blocks: [], begun: false, apart: false };
			return true;
		}
		if (mark.kind === 'line') return true;
		// Words typed in place of the line are words.
		if (mark.kind === 'end') return b.own;
		const line = b.type === 'break' || b.type === 'blank';
		if (mark.kind === 'rule') {
			if (line) put(block('break'));
			return line;
		}
		if (mark.kind === 'scene' || mark.kind === 'loose') {
			if (!line && b.type !== 'heading' && b.type !== 'mark') return false;
			begun = true;
			if (front.length) endFront();
			if (mark.kind === 'loose') {
				chapter = null;
				within.length = Math.min(within.length, mark.depth);
				part = within.at(-1) ?? null;
			}
			scene = section('scene', b.type === 'heading' ? mark.title || titleOf(b) : '');
			(chapter ?? part)?.children.push(scene);
			if (!chapter && !part) root.push(scene);
		} else {
			if (b.type !== 'heading' && b.type !== 'mark') return false;
			begun = true;
			if (front.length) endFront();
			scene = null;
			const title =
				b.type === 'mark' ? (FRONT_NAMES[mark.role] ?? '') : mark.title || leftOver(b, mark);
			const s = section(mark.kind, title, mark.role, mark.numbered);
			within.length = Math.min(within.length, mark.depth);
			part = within.at(-1) ?? null;
			(part?.children ?? root).push(s);
			if (mark.kind === 'part') {
				within.push(s);
				part = s;
				chapter = null;
			} else chapter = s;
			if (mark.numbered && !mark.role) {
				if (mark.kind === 'part') parts++;
				else if (mark.kind === 'chapter') chapters++;
			}
			notes(s, b.notes);
		}
		broken = false;
		base = mark.base;
		return true;
	};

	/** Whether a chapter is open, and not a page such as a dedication. */
	const inChapter = () => chapter?.kind === 'chapter';
	const numbers = choices.lines ? numberLines(m.blocks) : new Set<number>();
	const bare = (b: Block): Named => {
		const n = bareNumber(b.text);
		return n
			? { kind: 'chapter', role: '', number: n.number, title: n.title }
			: readHeading(b.text);
	};
	/** Whether any heading or line begins a chapter; without one the book is a single run. */
	let begun = false;

	const { blocks } = m;
	/** Whether a part's heading has chapters under it. One with only text is a chapter beside the parts. */
	const holdsChapters = (from: number): boolean => {
		for (let j = from + 1; j < blocks.length; j++) {
			if (blocks[j].type !== 'heading') continue;
			if (blocks[j].level === choices.chapter) return true;
			if (blocks[j].level <= choices.part!) return false;
		}
		return false;
	};
	/** What each folder that the file being read is in has become, the outermost first. */
	const folders: string[] = [];
	/** Whether a folder is of chapters: it says it is a part, or has folders in it. */
	const ofChapters = (at: number): boolean => {
		if (readHeading(blocks[at].text).kind === 'part') return true;
		const next = blocks.slice(at + 1).find((x) => x.type === 'folder');
		return !!next && next.level > blocks[at].level;
	};
	for (let i = 0; i < blocks.length; i++) {
		const b = blocks[i];
		/** A line set apart just after a heading that has only a number is its title. */
		const under = (named: Named): string => {
			if (named.title || named.number === null) return '';
			let j = i + 1;
			while (blocks[j]?.type === 'blank') j++;
			const next = blocks[j];
			if (!next || next.notes.length || !next.text || next.text.length > 80) return '';
			const heads =
				next.type === 'heading' &&
				next.level !== choices.part &&
				next.level !== choices.chapter &&
				next.level !== choices.scene;
			const line = next.type === 'text' && next.apart && !/[.,;:!?"\u201d]$/.test(next.text);
			if ((!heads && !line) || isLine(next) || numbers.has(j)) return '';
			i = j;
			return next.text.replace(/\s+/g, ' ').trim();
		};
		if (marked) {
			if (made && !(b.mark && b.mark.kind !== 'line')) {
				const heads =
					b.type === 'heading' && (b.level === choices.part || b.level === choices.chapter);
				// It goes on to the end of its page, or to a chapter begun on it.
				if (!heads && (b.type !== 'page' || !made.begun)) {
					if (b.type === 'page') made.apart = true;
					else if (b.type !== 'mark') {
						// Lines typed above its first one are on it too.
						if (!made.begun && !made.apart)
							made.blocks.push(...front.splice(front.findLastIndex((x) => x.type === 'page') + 1));
						made.begun = true;
						made.blocks.push(b);
					}
					continue;
				}
			}
			endMade();
			if (b.mark && follow(b, b.mark)) continue;
		}
		switch (b.type) {
			case 'folder':
			case 'file': {
				let as = b.type === 'folder' ? choices.folders : choices.files;
				if (!as) break;
				// Folders of chapters may be in folders of their own, which are parts.
				if (b.type === 'folder' && as === 'chapter' && ofChapters(i)) as = 'part';
				if (choices.folders) {
					folders.length = Math.min(folders.length, b.level - 1);
					if (b.type === 'folder') folders.push(as);
					else {
						// A file beside the folders is not in the last of them.
						if (!folders.length) part = null;
						if (choices.folders === 'chapter' && folders.at(-1) !== 'chapter') as = 'chapter';
					}
				}
				begun = true;
				// A file that begins with a heading goes by it, not by its name.
				let j = i + 1;
				while (blocks[j]?.type === 'blank') j++;
				let from = b;
				if (b.type === 'file' && blocks[j]?.type === 'heading') {
					from = blocks[j];
					i = j;
				}
				if (as === 'scene') {
					if (!chapter) open('chapter', section('chapter', ''));
					openScene(from.text.replace(/\s+/g, ' ').trim());
					notes(scene!, from.notes);
				} else {
					const named = as === 'chapter' ? bare(from) : readHeading(from.text);
					head(from, as, named, under(named));
				}
				break;
			}
			case 'mark':
				break;
			case 'heading': {
				if (base && b.level > base) {
					put(b);
					break;
				}
				const as =
					b.level === choices.part ? 'part' : b.level === choices.chapter ? 'chapter' : null;
				if (as) {
					begun = true;
					const named = as === 'chapter' ? bare(b) : readHeading(b.text);
					if (as === 'part' && choices.chapter !== null && !named.kind && !holdsChapters(i)) {
						part = null;
						head(b, 'chapter', named, '');
					} else head(b, as, named, under(named));
				} else if (b.level === choices.scene && chapter) {
					openScene(b.text.replace(/\s+/g, ' ').trim());
					notes(scene!, b.notes);
				} else put(b);
				break;
			}
			case 'break':
				if (choices.breaks && inChapter()) broken = true;
				else put(b);
				break;
			case 'blank':
				if (choices.blankLines && inChapter() && blocks[i - 1]?.type === 'text') broken = true;
				else if (nowhere()) front.push(b);
				break;
			case 'page': {
				if (nowhere() && !choices.pages) front.push(b);
				else {
					let j = i + 1;
					while (blocks[j]?.type === 'blank' || blocks[j]?.type === 'page') j++;
					const next = blocks[j];
					if (choices.pages) {
						i = j - 1;
						if (!next) break;
						begun = true;
						open('chapter', section('chapter', ''));
						break;
					}
					// Before a chapter a new page is as it should be.
					const said = marked && (next?.mark || next?.type === 'mark' || blocks[i - 1]?.mark);
					if (
						!said &&
						next &&
						!(next.type === 'heading' && next.level === choices.chapter) &&
						!isLine(next)
					)
						pageBreaks++;
				}
				break;
			}
			default: {
				const line = choices.lines && (isLine(b) || numbers.has(i));
				if (!line) {
					put(b);
					break;
				}
				begun = true;
				const named = numbers.has(i) ? bare(b) : readHeading(b.text);
				head(b, named.kind === 'part' ? 'part' : 'chapter', named, under(named));
			}
		}
	}
	endMade();
	if (front.length && !begun) {
		// Nothing says where a chapter begins: the book is one.
		const all = front;
		front = [];
		open('chapter', section('chapter', m.title));
		for (const b of all) {
			if (b.type === 'title' && sameWords(b.text, m.title)) continue;
			if (b.type === 'break' && choices.breaks) broken = true;
			else if (b.type === 'blank')
				broken ||= choices.blankLines && bodies.get(scene ?? chapter!)!.length > 0;
			else if (b.type !== 'page') put(b);
		}
	} else if (front.length) endFront();

	const finish = (s: BookSection) => {
		s.body = docOf([...bodies.get(s)!, ...(endNotes.get(s) ?? [])]);
		s.children.forEach(finish);
	};
	root.forEach(finish);
	const files = usedFiles(root, m.files);
	if (endNotes.size) {
		const all = blocks.reduce((n, b) => n + b.notes.length, 0);
		notices.add(
			'changed',
			'',
			'Footnotes were moved to the end of the scene or chapter they are in.',
			all
		);
	}
	if (!choices.blankLines && m.found.blankLines < blocks.length * 0.2)
		notices.add(
			'changed',
			'',
			'Empty lines between paragraphs were taken out.',
			m.found.blankLines
		);
	notices.add(
		'left-out',
		'',
		'Pages the book makes by itself, such as its title page, were left out.',
		madePages
	);
	notices.add('changed', '', 'Page breaks inside chapters were taken out.', pageBreaks);
	return {
		title: m.title,
		author: m.author,
		sections: root,
		files,
		notices: notices.list()
	};
}

/** A footnote as it stands at a section's end: its number, then its words. */
function numberedNote({ n, blocks }: Note): JSONContent[] {
	const [first, ...rest] = blocks;
	if (first?.type !== 'paragraph') return [paragraph([text(`[${n}]`)]), ...blocks];
	return [paragraph(tidy([text(`[${n}] `), ...(first.content ?? [])])), ...rest];
}

/**
 * The one heading of the first level that a manuscript opens with, above all
 * its others, is the book's title, not a chapter: this marks it as one.
 */
export function markTitle(blocks: Block[]) {
	const first = blocks.find((b) => !['blank', 'page', 'file', 'mark'].includes(b.type));
	if (first?.type !== 'heading' || first.mark || first.notes.length || readHeading(first.text).kind)
		return;
	const headings = blocks.filter((b) => b.type === 'heading');
	const above = headings.every((b) => b === first || b.level > first.level);
	if (above && headings.length > 2) first.type = 'title';
}

/** The title and author a manuscript opens with, when nothing else says them. */
export function openingTitle(blocks: Block[]): { title: string; author: string } {
	const lines = blocks.filter((b) => b.type !== 'blank' && b.type !== 'mark').slice(0, 3);
	const clean = (b: Block) => b.text.replace(/\s+/g, ' ').trim();
	const [first, second] = lines;
	const opens =
		first?.type === 'text' &&
		first.apart &&
		first.text &&
		!isLine(first) &&
		(second?.type === 'text' || second?.type === 'page');
	if (!opens) return { title: '', author: '' };
	const by = lines
		.slice(1)
		.map(clean)
		.find((s) => /^by \S/i.test(s) && s.length < 80);
	return { title: clean(first), author: by?.replace(/^by /i, '') ?? '' };
}

/** A line of text as a block: a scene break, an empty line, or a paragraph. */
export function lineBlock(node: JSONContent, apart: boolean, notes: Note[] = []): Block {
	const words = plain(node);
	const trimmed = words.trim();
	const isParagraph = node.type === 'paragraph';
	if (isParagraph && !trimmed && !(node.content ?? []).some((n) => n.type === 'image'))
		return block('blank');
	if (isParagraph && !notes.length && isBreakLine(trimmed))
		return block('break', { node, text: trimmed, apart });
	const short = isParagraph && trimmed.length <= 100 ? trimmed : '';
	return block('text', { node, text: short, apart, notes });
}
