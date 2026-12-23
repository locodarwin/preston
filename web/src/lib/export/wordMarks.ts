// What a Word file made here says of its own sections, so that it comes back
// as the book it was: bookmarks with names of their own beside the ordinary
// headings. Word hides a bookmark that begins with a line, keeps it while the
// text around it is edited, and lets it go when its text is deleted. Any other
// program sees plain headings and nothing else.
import type { SectionRole } from '../book/types';

/**
 * 'loose' is a scene in no chapter. The rest are not sections: 'made' begins a
 * page the export wrote by itself, such as the title page, 'line' says what
 * one line of such a page said, 'end' is the line that closes a manuscript, and
 * 'rule' a line drawn within a scene, which looks the same as a break between
 * two.
 */
export const MARK_KINDS = [
	'part',
	'chapter',
	'scene',
	'matter',
	'loose',
	'made',
	'line',
	'end',
	'rule'
] as const;
export type MarkKind = (typeof MARK_KINDS)[number];

export interface WordMark {
	kind: MarkKind;
	role: SectionRole;
	numbered: boolean;
	/**
	 * Around the title in a heading, or in the line that parts two scenes.
	 * False for one that stands before the text, where there is no such line.
	 */
	headed: boolean;
	/** How many parts it is in. */
	depth: number;
	/** The heading level its own text begins under. */
	base: number;
	/**
	 * For 'line' and 'end', what the export wrote there (printOf), so that
	 * anything somebody has typed since is told from it.
	 */
	print?: string;
}

const ROLES: readonly SectionRole[] = [
	'title-page',
	'copyright',
	'dedication',
	'epigraph',
	'contents',
	'foreword',
	'preface',
	'introduction',
	'prologue',
	'interlude',
	'epilogue',
	'afterword',
	'acknowledgments',
	'about-author',
	'also-by',
	'other'
];
/** Enough of a role's name to tell it from the others. */
const short = (role: string) => role.replace('-', '').slice(0, 9);

const LETTERS = 9;

/**
 * Nine letters that stand for a line's words and pictures, whatever its
 * spacing: a word processor may change that when it saves a file.
 */
export function printOf(words: string, pictures: Uint8Array[] = []): string {
	let a = 0x9e3779b9;
	let b = 0x85ebca6b;
	const mix = (n: number) => {
		a = Math.imul(a ^ n, 0x01000193);
		b = Math.imul(b ^ n, 0x5bd1e995);
		b ^= b >>> 15;
	};
	for (const c of words.normalize('NFC').replace(/[\s\p{C}]+/gu, '')) mix(c.codePointAt(0)!);
	for (const bytes of pictures) {
		mix(-1);
		for (const byte of bytes) mix(byte);
	}
	a ^= a >>> 16;
	b ^= b >>> 13;
	let n = (a >>> 0) * 0x200 + ((b >>> 0) % 0x200);
	let out = '';
	for (let i = 0; i < LETTERS; i++) {
		out += String.fromCharCode(97 + (n % 26));
		n = Math.floor(n / 26);
	}
	return out;
}

/** A bookmark's name: forty characters at most, no two in a file the same. */
export const markName = (m: WordMark, n: number): string =>
	`_Preston_${m.kind}_${m.print ?? short(m.role)}_${m.numbered ? 'n' : 'u'}${m.headed ? 'h' : 't'}${Math.min(9, m.depth)}${Math.min(9, m.base)}_${n}`;

const NAME = /^_Preston_([a-z]{3,7})_([a-z]{0,9})_([nu])([ht])(\d)(\d)_\d{1,9}$/i;

/** What a bookmark says, or null for any that is not one of these. */
export function readMark(name: string): WordMark | null {
	const m = NAME.exec(name);
	const kind = m && MARK_KINDS.find((k) => k === m[1].toLowerCase());
	if (!m || !kind) return null;
	const said = m[2].toLowerCase();
	const printed = kind === 'line' || kind === 'end';
	return {
		kind,
		role: (!printed && ROLES.find((r) => short(r) === said)) || '',
		numbered: m[3].toLowerCase() === 'n',
		headed: m[4].toLowerCase() === 'h',
		depth: Number(m[5]),
		base: Number(m[6]),
		...(printed ? { print: said } : {})
	};
}
