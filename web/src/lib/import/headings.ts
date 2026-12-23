// What a heading says a part of a book is: "Chapter Three: The Missing Line",
// "Part II", "Prologue", "Acknowledgments".
import type { SectionRole } from '../book/types';

export interface Named {
	kind: 'part' | 'chapter' | 'scene' | 'matter' | null;
	role: SectionRole;
	/** Its number, or null when it says none. */
	number: number | null;
	/** What is left once its kind and number are taken off. */
	title: string;
}

const ONES =
	'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(
		' '
	);
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const ORDINALS =
	'first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth'.split(' ');
const NUMBERS = new Map<string, number>();
ONES.forEach((w, i) => NUMBERS.set(w, i + 1));
ORDINALS.forEach((w, i) => NUMBERS.set(w, i + 1));
TENS.forEach((t, i) => {
	NUMBERS.set(t, (i + 2) * 10);
	ONES.slice(0, 9).forEach((o, j) => NUMBERS.set(`${t}-${o}`, (i + 2) * 10 + j + 1));
});
const WORDS = [...NUMBERS.keys()]
	.sort((a, b) => b.length - a.length)
	.map((w) => w.replace('-', '[- ]'));
const HUNDRED = `(?:(?:one|a) hundred(?:(?: and)? (?:${WORDS.join('|')}))?)`;
const NUMBER = `\\d{1,4}|(?=[ivxlc])(?:c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})|${HUNDRED}|${WORDS.join('|')}`;

function numberOf(s: string): number | null {
	const w = s.toLowerCase().trim().replace(/\s+/g, ' ');
	if (/^\d+$/.test(w)) return Number(w);
	const word = NUMBERS.get(w.replace(' ', '-'));
	if (word) return word;
	const more = /^(?:one|a) hundred(?:(?: and)? (.+))?$/.exec(w);
	if (more) return 100 + (more[1] ? (NUMBERS.get(more[1].replace(' ', '-')) ?? 0) : 0);
	const values: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100 };
	let n = 0;
	for (let i = 0; i < w.length; i++) {
		const v = values[w[i]];
		if (!v) return null;
		n += v < (values[w[i + 1]] ?? 0) ? -v : v;
	}
	return n || null;
}

const KINDS: [Named['kind'], string][] = [
	['chapter', 'chapter|chap\\.?|ch\\.|kapitel|chapitre|cap[ií]tulo|capitolo|hoofdstuk|kapittel'],
	['part', 'part|book|act|volume|teil|partie|parte|deel'],
	['scene', 'scene|szene|sc[eè]ne|escena']
];
const COUNTED = KINDS.map(
	([kind, words]) =>
		[kind, new RegExp(`^(?:${words})\\s+(${NUMBER})(?![\\p{L}\\p{N}])([\\s\\S]*)$`, 'iu')] as const
);
const PART_FIRST = new RegExp(
	`^(${ORDINALS.join('|')})\\s+(part|book|act)(?![\\p{L}\\p{N}])([\\s\\S]*)$`,
	'iu'
);
const BARE = new RegExp(
	`^(${NUMBER})(?:\\s*[.):\\u2013\\u2014-]\\s*|\\s*\\n\\s*|$)([\\s\\S]*)$`,
	'iu'
);

/** Pages and chapters known by name, by what their headings say. */
const ROLES: [RegExp, 'chapter' | 'matter', SectionRole][] = [
	[/^prologue?$/i, 'chapter', 'prologue'],
	[/^(?:epilogue?|coda)$/i, 'chapter', 'epilogue'],
	[/^interlude$/i, 'chapter', 'interlude'],
	[/^(?:title page)$/i, 'matter', 'title-page'],
	[/^copyright(?: page| notice)?$/i, 'matter', 'copyright'],
	[/^dedication$/i, 'matter', 'dedication'],
	[/^epigraph$/i, 'matter', 'epigraph'],
	[/^(?:table of )?contents$/i, 'matter', 'contents'],
	[/^for[e]?word$/i, 'matter', 'foreword'],
	[/^preface$/i, 'matter', 'preface'],
	[/^introduction$/i, 'matter', 'introduction'],
	[/^afterword$/i, 'matter', 'afterword'],
	[/^acknowledge?ments?$/i, 'matter', 'acknowledgments'],
	[/^about the authors?$/i, 'matter', 'about-author'],
	[/^(?:also by|other books by|books by)(?: .{1,60})?$/i, 'matter', 'also-by'],
	[
		/^(?:author['\u2019]s note|historical note|a note (?:on|from) .{1,60}|glossary|bibliography|appendix(?: \w{1,4})?)$/i,
		'matter',
		'other'
	]
];

/** What comes between a number and a title: "Chapter 3: X", "Chapter 3 - X", or a line of its own. */
const SEPARATOR = /^\s*(?:[:.\u2013\u2014|-]+|\n)\s*/;

/** What a heading, or a line that stands as one, says it is. */
export function readHeading(raw: string): Named {
	const s = raw
		.replace(/[^\S\n]+/g, ' ')
		.replace(/ ?\n ?/g, '\n')
		.trim();
	for (const [test, kind, role] of ROLES) {
		if (test.test(s)) return { kind, role, number: null, title: s.replace(/\n/g, ' ') };
		// "Prologue: The Wreck", "Epilogue - Ten years on".
		if (kind !== 'chapter') continue;
		const m = /^(\w+)\s*(?:[:\u2013\u2014-]|\n)\s*(\S[\s\S]*)$/.exec(s);
		if (m && test.test(m[1])) return { kind, role, number: null, title: s.replace(/\n/g, ': ') };
	}
	const counted = (kind: Named['kind'], number: string, rest: string): Named => ({
		kind,
		role: '',
		number: numberOf(number),
		title: rest.replace(SEPARATOR, '').replace(/\n/g, ' ').trim()
	});
	for (const [kind, test] of COUNTED) {
		const m = test.exec(s);
		if (m) return counted(kind, m[1], m[2]);
	}
	const first = PART_FIRST.exec(s);
	if (first) return counted('part', first[1], first[3]);
	return { kind: null, role: '', number: null, title: s.replace(/\n/g, ' ') };
}

/** The number a heading that is a number, or begins with one, has: "3", "III.", "3. The Line". */
export function bareNumber(raw: string): { number: number; title: string } | null {
	const m = BARE.exec(raw.trim());
	const number = m && numberOf(m[1]);
	return m && number ? { number, title: m[2].replace(/\s+/g, ' ').trim() } : null;
}

/**
 * Whether a line typed as any other is a heading: "Chapter Three", "PART TWO:
 * LOW WATER", but not "Chapter three was missing." `apart` is a line that is
 * centered, all bold or alone on its page.
 */
export function isHeadingLine(raw: string, apart: boolean): boolean {
	const s = raw.trim();
	if (!s || s.length > 100) return false;
	const named = readHeading(s);
	if (named.role) return apart || !/[.,;]$/.test(s);
	if (named.kind !== 'chapter' && named.kind !== 'part') return false;
	if (!named.title) return !/[,;]$/.test(s);
	const separated = /^\S+\s+(?:\S+(?:[- ]\S+)?)\s*(?:[:\u2013\u2014|-]|\.\s|\n)/.test(s);
	return (
		apart || (separated && !/[.,;]$/.test(s)) || (s === s.toUpperCase() && s !== s.toLowerCase())
	);
}

const BREAK =
	/^(?:[*#~\u2022\u00b7\u25c6\u25c7\u2756\u2766\u2767\u2042\u2217\u25cf\u25cb\u2726\u2605\u2606=_+\u2013\u2014-]\s*){1,15}$/u;

/** Whether a line is a scene break: ***, * * *, #, ~, or an ornament. */
export function isBreakLine(raw: string): boolean {
	const s = raw.trim();
	// A lone dash or plus is more likely the start of something somebody typed.
	return s.length <= 40 && BREAK.test(s) && !/^[-_=+\u2013\u2014]{1,2}$/.test(s);
}
