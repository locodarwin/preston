// The step every format begins with: a book's tree of sections, with what is
// left out gone and what was chosen kept, numbered, then laid flat in the
// order it is read. Bodies are read later, a section at a time.
import type { Book, BookSection, SectionRole } from '../book/types';
import { cleanBody, tidy, type Block } from './body';
import { ExportError, Notices } from './job';
import { ROLE_NAMES, wordsFor, writeNumber, type NumberStyle } from './labels';
import { cleanLine, cleanText, readLanguage, type Language } from './text';

export interface OrderOptions {
	/**
	 * The sections to export by ID, each with everything in it; the whole book
	 * when not given. A chosen scene or chapter keeps the headings it sits under
	 * and the number it has in the whole book.
	 */
	sections?: Iterable<string>;
	/** Front and back matter. A prologue, interlude, epilogue or introduction stays either way. */
	matter?: boolean;
	/** How chapters and parts are numbered: 'words' (One) unless said otherwise. */
	numbers?: NumberStyle;
	/** "Chapter" and "Part" beside the number. */
	numberWords?: boolean;
	/** The titles of parts and chapters. Their numbers show either way. */
	titles?: boolean;
	/** The titles of scenes, as headings. Off unless asked for. */
	sceneTitles?: boolean;
	/** What stands between scenes, `* * *` unless said otherwise. '' leaves a blank line. */
	separator?: string;
	/** A title page made from the book's details, where the book has none of its own. */
	titlePage?: boolean;
	/** A table of contents, where the book has no page for one. */
	contents?: boolean;
}

/** A section that made it into the export. */
export interface ChosenSection {
	section: BookSection;
	/** Its number, for a part or a chapter that takes one. */
	number: number | null;
	/** Whether its own words are exported, or only its heading, for what was chosen under it. */
	whole: boolean;
	children: ChosenSection[];
}

/** The pages of a story, which stay when front and back matter is left out. */
const STORY_ROLES: SectionRole[] = ['prologue', 'interlude', 'epilogue', 'introduction'];
/** Pages a book prints with no heading over them. */
const QUIET_ROLES: SectionRole[] = ['title-page', 'copyright', 'dedication', 'epigraph'];

/** Deeper than the app nests sections, so only a broken book reaches it. */
const DEEPEST = 32;

/**
 * The sections to export, as a tree. Numbers are those of the whole book: a
 * chapter left out of exports takes none, one merely not chosen keeps its own.
 */
export function chooseSections(
	book: Book,
	options: Pick<OrderOptions, 'sections' | 'matter'>,
	notices: Notices
): ChosenSection[] {
	const chosen = options.sections ? new Set(options.sections) : null;
	// Parts and chapters each count through the whole book, as the manuscript page
	// has them (place() in manuscript/outline.ts).
	let chapters = 0;
	let parts = 0;
	const walk = (sections: BookSection[], inChosen: boolean, depth: number): ChosenSection[] => {
		const out: ChosenSection[] = [];
		if (depth > DEEPEST) return out;
		for (const section of sections) {
			if (!section.included) {
				if (chosen?.has(section.id))
					notices.add(
						'left-out',
						sectionName(section),
						'It was chosen, but it is set to be left out of exports.'
					);
				continue;
			}
			if (options.matter === false && isExtra(section)) continue;
			const whole = inChosen || !chosen || chosen.has(section.id);
			// Counted before anything is dropped for not being chosen.
			const counts = section.numbered && !section.role;
			const number =
				counts && section.kind === 'chapter'
					? ++chapters
					: counts && section.kind === 'part'
						? ++parts
						: null;
			const children = walk(section.children, whole, depth + 1);
			if (whole || children.length) out.push({ section, number, whole, children });
		}
		return out;
	};
	const tree = walk(book.sections, false, 0);
	if (!tree.length) throw new ExportError('There is nothing to export.');
	return tree;
}

const isExtra = (s: BookSection) => s.kind === 'matter' && !STORY_ROLES.includes(s.role);

/** What a section is called in notices and in a table of contents. */
export function sectionName(section: BookSection): string {
	return (
		cleanLine(section.title) ||
		(section.role ? ROLE_NAMES[section.role] : undefined) ||
		{
			part: 'Untitled part',
			chapter: 'Untitled chapter',
			scene: 'Untitled scene',
			matter: 'Untitled'
		}[section.kind] ||
		'Untitled'
	);
}

/** One section's words within an item. */
export interface Piece {
	section: BookSection;
	/** Its heading, for a scene whose title shows. */
	title: string;
	/** What it is called in notices. */
	where: string;
}

/** One stretch of the book: a page of its own in an e-book, a new page in print. */
export interface ReadingItem {
	/** 'scenes' are scenes in no chapter; 'title-page' and 'contents' may be made here. */
	kind: 'title-page' | 'contents' | 'part' | 'chapter' | 'scenes' | 'matter';
	role: SectionRole;
	place: 'front' | 'body' | 'back';
	/** What it was made of; nothing for scenes in no chapter and for pages made here. */
	section: BookSection | null;
	/** Its number as it is read, such as "Chapter Three", or ''. */
	label: string;
	/** Its title as it is shown, or ''. */
	title: string;
	/** What a table of contents calls it, or '' for scenes that have no name. */
	name: string;
	/** How many parts it is in. */
	depth: number;
	pieces: Piece[];
}

export interface ReadingOrder {
	items: ReadingItem[];
	language: Language;
	title: string;
	subtitle: string;
	author: string;
	description: string;
	series: { name: string; number: string } | null;
	separator: string;
	contentsName: string;
	coverName: string;
}

/** A label and a title on one line, as a table of contents has them. */
export function joined(label: string, title: string): string {
	if (!label || !title) return label || title;
	// "1. The Quay", "Chapter One: The Quay", and a wide space after Chinese, Japanese or Korean.
	const between = /^\d+$/.test(label) ? '. ' : /[章部장부]$/.test(label) ? '\u3000' : ': ';
	return label + between + title;
}

/** The book laid flat, in the order it is read, with its headings worked out. */
export function readingOrder(book: Book, options: OrderOptions, notices: Notices): ReadingOrder {
	const title = cleanLine(book.title) || 'Untitled';
	let language = readLanguage(book.language);
	if (!language) {
		language = readLanguage('en')!;
		notices.add('changed', title, 'The book has no valid language, so the file says English.');
	}
	const words = wordsFor(language.base);
	const style = options.numbers ?? 'words';
	const tree = chooseSections(book, options, notices);

	const items: ReadingItem[] = [];
	let figures = false;
	const label = (kind: 'part' | 'chapter', number: number | null) => {
		if (number === null || style === 'none') return '';
		if (options.numbers === 'words' && language.base !== 'en') figures = true;
		const n = writeNumber(number, style, language.base);
		return options.numberWords === false ? n : words[kind](n);
	};
	const piece = (section: BookSection): Piece => ({
		section,
		title: section.kind === 'scene' && options.sceneTitles ? cleanLine(section.title) : '',
		where: sectionName(section)
	});
	// `into` is the part or chapter whose scenes these are, until something
	// else comes between them.
	const lay = (sections: ChosenSection[], into: ReadingItem | null, depth: number) => {
		let open = into;
		for (const { section, number, whole, children } of sections) {
			const { kind, role } = section;
			if (kind === 'scene') {
				if (!open || items[items.length - 1] !== open) {
					open = {
						kind: 'scenes',
						role: '',
						place: 'body',
						section: null,
						label: '',
						title: '',
						name: '',
						depth,
						pieces: []
					};
					items.push(open);
				}
				if (whole) open.pieces.push(piece(section));
				lay(children, open, depth);
				continue;
			}
			const own = cleanLine(section.title);
			const numbered = kind === 'matter' ? '' : label(kind, number);
			const quiet = kind === 'matter' && QUIET_ROLES.includes(role);
			// A page like a foreword is headed by what it is when it has no title.
			const what = role && role !== 'other' && language.base === 'en' ? ROLE_NAMES[role] : '';
			const page = kind === 'matter' && (role === 'title-page' || role === 'contents');
			// With titles off, one with no number keeps its title: nothing else names it.
			const hidden = quiet || (options.titles === false && number !== null);
			const item: ReadingItem = {
				kind: page ? role : kind,
				role,
				place: 'body',
				section,
				label: numbered,
				title: hidden ? '' : own || what,
				name: '',
				depth,
				pieces: whole ? [piece(section)] : []
			};
			item.name = joined(item.label, item.title) || joined(numbered, own) || sectionName(section);
			items.push(item);
			lay(children, item, kind === 'part' ? depth + 1 : depth);
		}
	};
	lay(tree, null, 0);
	if (figures)
		notices.add(
			'changed',
			title,
			'Numbers are written as figures: number words are only known in English.'
		);

	// Matter before the story is front matter, matter after it is back matter.
	const story = items.map(
		(i) => i.kind !== 'matter' && i.kind !== 'title-page' && i.kind !== 'contents'
	);
	const first = story.indexOf(true);
	const last = story.lastIndexOf(true);
	if (first >= 0)
		items.forEach((item, i) => (item.place = i < first ? 'front' : i > last ? 'back' : 'body'));

	const page = (kind: 'title-page' | 'contents', name: string): ReadingItem => ({
		kind,
		role: kind,
		place: 'front',
		section: null,
		label: '',
		title: '',
		name,
		depth: 0,
		pieces: []
	});
	if (options.titlePage !== false && !items.some((i) => i.kind === 'title-page'))
		items.unshift(page('title-page', ROLE_NAMES['title-page']));
	const given = items.find((i) => i.kind === 'contents');
	if (given) {
		given.name = given.title ||= words.contents;
		// Its entries are made for each file, so what was typed there gives way.
		if (
			given.pieces.some(
				(p) => tidy(cleanBody(p.section.body, { notices: new Notices(), where: '' })).length
			)
		)
			notices.add(
				'changed',
				given.name,
				'What this page says was replaced by a table of contents.'
			);
	} else if (options.contents !== false) {
		// After the pages a book prints before it.
		let at = 0;
		while (at < items.length && QUIET_ROLES.includes(items[at].role)) at++;
		items.splice(at, 0, { ...page('contents', words.contents), title: words.contents });
	}
	// A story with no chapters still has one entry in its table of contents.
	if (!items.some((i) => i.name && i.place === 'body')) {
		const scenes = items.find((i) => i.kind === 'scenes');
		if (scenes) scenes.name = title;
	}

	const series = cleanLine(book.series?.name);
	return {
		items,
		language,
		title,
		subtitle: cleanLine(book.subtitle),
		author: cleanLine(book.author),
		description: cleanText(book.description).trim(),
		series: series ? { name: series, number: cleanLine(book.series?.number) } : null,
		separator: cleanLine(options.separator ?? '* * *'),
		contentsName: words.contents,
		coverName: words.cover
	};
}

/** What an item's page holds under its heading, piece by piece, checked and tidied. */
export function* readPieces(
	item: ReadingItem,
	notices: Notices,
	appLinks = false
): Generator<{
	section: BookSection;
	title: string;
	where: string;
	blocks: Block[];
	separated: boolean;
}> {
	let any = false;
	for (const { section, title, where } of item.pieces) {
		const blocks = tidy(cleanBody(section.body, { notices, where, appLinks }));
		if (!blocks.length && !title) continue;
		// A heading of its own parts a scene from the one before well enough.
		yield { section, title, where, blocks, separated: any && !title };
		any = true;
	}
}
