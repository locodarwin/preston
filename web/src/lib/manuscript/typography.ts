// Smart typography: what a typed character becomes. Straight quotes turn into
// the language's own, two hyphens into a dash and three periods into an
// ellipsis. Pure: typing.ts puts the answer into the text.

export interface Typography {
	quotes: boolean;
	dashes: boolean;
	ellipses: boolean;
}

export const ALL_ON: Typography = { quotes: true, dashes: true, ellipses: true };

export interface Quotes {
	/** What the " key opens and closes. */
	double: [string, string];
	/** What the ' key opens and closes, where it is not an apostrophe. */
	single: [string, string];
	/** What two hyphens make. */
	dash: string;
}

const NARROW = '\u202f';
const EM = '—';
const EN = '–';
const ENGLISH: Quotes = { double: ['“', '”'], single: ['‘', '’'], dash: EM };
const LOW: Quotes = { double: ['„', '“'], single: ['‚', '‘'], dash: EN };
const LOW_HIGH: Quotes = { double: ['„', '”'], single: ['‚', '’'], dash: EN };
const RIGHT_BOTH: Quotes = { double: ['”', '”'], single: ['’', '’'], dash: EN };

const LANGUAGES: Record<string, Quotes> = {
	bg: LOW,
	cs: LOW,
	da: { double: ['»', '«'], single: ['›', '‹'], dash: EN },
	de: LOW,
	'de-ch': { double: ['«', '»'], single: ['‹', '›'], dash: EN },
	el: { double: ['«', '»'], single: ['“', '”'], dash: EM },
	es: { double: ['«', '»'], single: ['“', '”'], dash: EM },
	'es-mx': ENGLISH,
	'es-us': ENGLISH,
	'es-419': ENGLISH,
	et: LOW,
	fi: RIGHT_BOTH,
	fr: { double: ['«' + NARROW, NARROW + '»'], single: ['“', '”'], dash: EM },
	'fr-ch': { double: ['«', '»'], single: ['‹', '›'], dash: EN },
	hr: { double: ['„', '”'], single: ['‘', '’'], dash: EN },
	hu: { double: ['„', '”'], single: ['»', '«'], dash: EN },
	is: LOW,
	it: { double: ['«', '»'], single: ['“', '”'], dash: EN },
	lt: LOW,
	nb: { double: ['«', '»'], single: ['‘', '’'], dash: EN },
	nn: { double: ['«', '»'], single: ['‘', '’'], dash: EN },
	no: { double: ['«', '»'], single: ['‘', '’'], dash: EN },
	pl: { double: ['„', '”'], single: ['«', '»'], dash: EN },
	pt: { double: ['«', '»'], single: ['“', '”'], dash: EM },
	'pt-br': ENGLISH,
	ro: LOW_HIGH,
	ru: { double: ['«', '»'], single: ['„', '“'], dash: EM },
	sk: LOW,
	sl: LOW,
	sv: RIGHT_BOTH,
	uk: { double: ['«', '»'], single: ['„', '“'], dash: EM }
};

/** A language's marks, by its region's rules where they differ. English's for one not listed. */
export function quotesOf(language: string): Quotes {
	const tag = language.toLowerCase().replace('_', '-');
	const [base, ...rest] = tag.split('-');
	return LANGUAGES[tag] ?? LANGUAGES[`${base}-${rest.at(-1)}`] ?? LANGUAGES[base] ?? ENGLISH;
}

/** A change to the line being typed, in characters from its start. */
export interface Edit {
	from: number;
	to: number;
	text: string;
}

// English words that begin with an apostrophe, which reads as an opening
// quote until the word is there.
const CLIPPED =
	/(^|[\s([{—–\-“"])‘(tis|twas|twere|twill|em|cause|til|till|bout|round|n|\d0s|\d\d)$/i;

const OPENS_AFTER = /[\s([{</\-“‘„‚«‹\ufffc]/;
const count = (text: string, mark: string) => text.split(mark).length - 1;

/** Whether a quote opened earlier in the line has not been closed. */
function isOpen(before: string, [open, close]: [string, string]): boolean {
	const o = open.trim();
	const c = close.trim();
	if (o === c) return count(before, o) % 2 === 1;
	return count(before, o) > count(before, c);
}

function quote(before: string, pair: [string, string], apostrophes: boolean): Edit {
	const at = before.length;
	const last = before.at(-1) ?? '';
	const [open, close] = pair;
	let opens = !last || OPENS_AFTER.test(last);
	// “I was—” closes after its dash; —“Never,” she said opens after one.
	if (last === EM || last === EN) opens = !isOpen(before, pair);
	if (open.length > 1 && last.trim() === '' && last && isOpen(before, pair)) {
		// French closes after a space: the one typed becomes the narrow one.
		return { from: at - 1, to: at, text: close };
	}
	if (apostrophes && !opens && /[\p{L}\p{N}]/u.test(last)) return { from: at, to: at, text: '’' };
	return { from: at, to: at, text: opens ? open : close };
}

/**
 * What typing a character at the end of a line's text does to it: the edits,
 * last to first, or null to type it as it is. before is the line up to the
 * cursor, with \ufffc for anything in it that is not text.
 */
export function typeset(
	before: string,
	typed: string,
	language: string,
	on: Typography
): Edit[] | null {
	const at = before.length;
	const marks = quotesOf(language);
	if (on.quotes) {
		if (typed === '"') return [quote(before, marks.double, false)];
		if (typed === "'") return [quote(before, marks.single, true)];
		if (/^en\b/i.test(language) && /[\s.,;:!?)\]—”’]/.test(typed)) {
			const m = CLIPPED.exec(before);
			if (m) {
				const mark = m.index + m[1].length;
				return [
					{ from: at, to: at, text: typed },
					{ from: mark, to: mark + 1, text: '’' }
				];
			}
		}
	}
	if (on.dashes && typed === '-' && /(^|[^-])-$/.test(before))
		return [{ from: at - 1, to: at, text: marks.dash }];
	if (on.ellipses && typed === '.' && /(^|[^.])\.\.$/.test(before))
		return [{ from: at - 2, to: at, text: '…' }];
	return null;
}
