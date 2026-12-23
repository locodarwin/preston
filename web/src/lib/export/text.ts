// Text on its way into a file: the characters XML refuses taken out, the ones
// it gives a meaning escaped, and which way a script runs. Everything in a
// book is untrusted, so every string an export writes passes through here.

// What XML 1.0 has no way to hold: most control characters, halves of a
// surrogate pair on their own, and the two noncharacters.
const FORBIDDEN =
	// eslint-disable-next-line no-control-regex
	/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** A value as text a file can hold, with line ends as `\n`. Anything but text is ''. */
export function cleanText(value: unknown): string {
	if (typeof value !== 'string') return '';
	return value.replace(/\r\n?/g, '\n').replace(FORBIDDEN, '');
}

/** Clean text on one line, with its runs of space made one: a title, a name. */
export function cleanLine(value: unknown): string {
	return cleanText(value).replace(/\s+/g, ' ').trim();
}

const ESCAPES: Record<string, string> = {
	'&': '&amp;',
	'<': '&lt;',
	'>': '&gt;',
	'"': '&quot;',
	"'": '&#39;',
	'\n': '&#10;',
	'\t': '&#9;'
};

/** Text between tags, in XML and HTML alike. */
export function escapeXml(value: string): string {
	return cleanText(value).replace(/[&<>]/g, (c) => ESCAPES[c]);
}

/** Text in a quoted attribute, in XML and HTML alike. */
export function escapeAttr(value: string): string {
	return cleanText(value).replace(/[&<>"'\n\t]/g, (c) => ESCAPES[c]);
}

const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;
const LETTER = /\p{L}/u;

export type Direction = 'ltr' | 'rtl';

export const hasRtl = (text: string): boolean => RTL.test(text);

/** The way text runs, by its first letter, or null where it has none. */
export function directionOf(text: string): Direction | null {
	const letter = LETTER.exec(text);
	if (!letter) return null;
	return RTL.test(letter[0]) ? 'rtl' : 'ltr';
}

/**
 * Text cut where its direction changes. What has no direction of its own
 * (spaces, digits, punctuation) stays with the words around it when they
 * agree, and goes with the paragraph's direction when they do not.
 */
export function directionRuns(
	text: string,
	base: Direction
): { text: string; direction: Direction }[] {
	if (!hasRtl(text)) return text ? [{ text, direction: LETTER.test(text) ? 'ltr' : base }] : [];
	const out: { text: string; direction: Direction }[] = [];
	const add = (piece: string, direction: Direction) => {
		if (!piece) return;
		const last = out[out.length - 1];
		if (last?.direction === direction) last.text += piece;
		else out.push({ text: piece, direction });
	};
	let before: Direction = base;
	let neutral = '';
	// Marks belong to the letter they sit on.
	for (const [piece] of text.matchAll(/\p{L}[\p{L}\p{M}]*|[^\p{L}]+/gu)) {
		if (!LETTER.test(piece)) {
			neutral += piece;
			continue;
		}
		// A word can still hold both, with nothing between them.
		for (const [word] of piece.matchAll(
			/[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]+|[^\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]+/gu
		)) {
			const direction: Direction = RTL.test(word) ? 'rtl' : 'ltr';
			add(neutral, before === direction ? direction : base);
			neutral = '';
			add(word, direction);
			before = direction;
		}
	}
	add(neutral, base);
	return out;
}

export interface Language {
	/** The tag as files write it, such as "en-US". */
	tag: string;
	/** The language alone, such as "en". */
	base: string;
	direction: Direction;
	/** The tag with a region, which Word needs, such as "ar-EG". */
	regional: string;
	region: string;
	script: string;
}

const RTL_SCRIPTS = ['Arab', 'Hebr', 'Syrc', 'Thaa', 'Nkoo', 'Adlm', 'Rohg', 'Mand', 'Samr'];

/** What a language tag says, or null for something that is not one. */
export function readLanguage(tag: unknown): Language | null {
	try {
		const locale = new Intl.Locale(cleanLine(tag));
		const full = locale.maximize();
		const region = locale.region ?? full.region ?? '';
		return {
			tag: locale.baseName,
			base: locale.language,
			direction: RTL_SCRIPTS.includes(full.script ?? '') ? 'rtl' : 'ltr',
			regional: region ? `${locale.language}-${region}` : locale.language,
			region,
			script: full.script ?? ''
		};
	} catch {
		return null;
	}
}

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu;

/** How many words text has. Chinese and Japanese count by character, as Word does. */
export function countWords(text: string): number {
	const cjk = text.match(CJK)?.length ?? 0;
	const rest = cjk ? text.replace(CJK, ' ') : text;
	let words = 0;
	for (const word of rest.split(/[\s\u2014]+/)) if (/[\p{L}\p{N}]/u.test(word)) words++;
	return words + cjk;
}
