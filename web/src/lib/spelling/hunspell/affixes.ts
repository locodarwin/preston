// Reads the affix file of a Hunspell dictionary (.aff): how a language's
// words are built from the stems in its word list. Written from the format's
// public description, hunspell(5). Lines it does not know are skipped, so a
// newer dictionary still opens.

/** A word's or an affix's flags. A flag of any of the four styles is a number. */
export type Flags = ReadonlySet<number>;
export const NO_FLAGS: Flags = new Set();

export interface Affix {
	flag: number;
	// Whether it goes together with an affix on the other end.
	cross: boolean;
	strip: string;
	add: string;
	// What the stem must look like where the affix meets it, or null for any.
	condition: Condition | null;
	flags: Flags;
}

// One set of letters for each place, from left to right; null is any letter.
export type Condition = ({ letters: string; not: boolean } | null)[];

export interface Rule {
	flag: number;
	repeat: '' | '*' | '?';
}

export interface Pattern {
	end: string;
	endFlag: number;
	start: string;
	startFlag: number;
	replacement: string;
}

export interface Replacement {
	from: string;
	to: string;
	atStart: boolean;
	atEnd: boolean;
}

export interface AffixFile {
	encoding: string;
	readFlags: (text: string) => Flags;
	// Affixes by the letters they add.
	prefixes: Map<string, Affix[]>;
	suffixes: Map<string, Affix[]>;
	longestPrefix: number;
	longestSuffix: number;
	// Prefixes that take a second prefix, rather than suffixes a second suffix.
	complexPrefixes: boolean;
	// Whether an affix may take the place of a whole stem.
	fullStrip: boolean;
	try: string;
	keyboard: string[];
	replacements: Replacement[];
	related: string[][];
	input: [string, string][];
	output: [string, string][];
	ignore: string;
	breaks: string[];
	checkSharpS: boolean;
	// The language's own letter case: Turkish and its relatives have a dotless i.
	language: string;
	noSplitSuggestions: boolean;
	// Flags with a meaning of their own; 0 when the file names none.
	flag: Record<FlagName, number>;
	compound: {
		min: number;
		max: number;
		rules: Rule[][];
		patterns: Pattern[];
		checkDuplicate: boolean;
		checkCase: boolean;
		checkTriple: boolean;
		simplifiedTriple: boolean;
		checkReplacements: boolean;
		moreSuffixes: boolean;
		syllableMax: number;
		vowels: string;
	};
}

const FLAG_NAMES = {
	FORBIDDENWORD: 'forbidden',
	NOSUGGEST: 'noSuggest',
	KEEPCASE: 'keepCase',
	NEEDAFFIX: 'needAffix',
	PSEUDOROOT: 'needAffix',
	CIRCUMFIX: 'circumfix',
	ONLYINCOMPOUND: 'onlyInCompound',
	COMPOUNDFLAG: 'compound',
	COMPOUNDBEGIN: 'compoundBegin',
	COMPOUNDMIDDLE: 'compoundMiddle',
	COMPOUNDEND: 'compoundEnd',
	COMPOUNDLAST: 'compoundEnd',
	COMPOUNDPERMITFLAG: 'compoundPermit',
	COMPOUNDFORBIDFLAG: 'compoundForbid',
	COMPOUNDROOT: 'compoundRoot',
	FORCEUCASE: 'forceUpper'
} as const;
export type FlagName = (typeof FLAG_NAMES)[keyof typeof FLAG_NAMES];

// Far beyond any real dictionary, so a damaged file cannot fill the memory.
const MOST_AFFIXES = 500_000;

/** How the file writes its letters, read before the rest can be. */
export function encodingOf(bytes: Uint8Array): string {
	const start = new TextDecoder('latin1').decode(bytes.subarray(0, 64 * 1024));
	const name = /^\s*SET\s+(\S+)/m.exec(start)?.[1] ?? 'ISO8859-1';
	const known = name.toLowerCase().replace(/^iso-?8859-?/, 'iso-8859-');
	return known.replace(/^microsoft-cp/, 'windows-').replace(/^cp(?=125)/, 'windows-');
}

export function decode(bytes: Uint8Array, encoding: string): string {
	try {
		return new TextDecoder(encoding).decode(bytes);
	} catch {
		return new TextDecoder('utf-8').decode(bytes);
	}
}

function flagReader(style: string, bytes: boolean, aliases: Flags[]): (text: string) => Flags {
	// The same few thousand sets repeat through a word list, so each is made once.
	const known = new Map<string, Flags>([['', NO_FLAGS]]);
	const split = (text: string): number[] => {
		if (style === 'num')
			return text
				.split(',')
				.map(Number)
				.filter((n) => n > 0);
		if (style === 'long')
			return (text.match(/../gs) ?? []).map((two) => two.charCodeAt(0) * 65536 + two.charCodeAt(1));
		if (style === 'utf-8') return Array.from(text, (one) => one.codePointAt(0)!);
		// Without a style a flag is one byte, even in a file written in UTF-8.
		return bytes ? [...new TextEncoder().encode(text)] : [...text].map((one) => one.charCodeAt(0));
	};
	return (text) => {
		let flags = known.get(text);
		if (!flags) {
			flags =
				(aliases.length > 0 && /^\d+$/.test(text) && aliases[Number(text) - 1]) ||
				new Set(split(text));
			known.set(text, flags);
		}
		return flags;
	};
}

function readCondition(text: string): Condition | null {
	if (!text || text === '.') return null;
	const places: Condition = [];
	for (const [part] of text.matchAll(/\[\^?[^\]]*\]|./gsu)) {
		if (part === '.') places.push(null);
		else if (part.length > 1 && part[0] === '[') {
			const not = part[1] === '^';
			places.push({ letters: part.slice(not ? 2 : 1, -1), not });
		} else places.push({ letters: part, not: false });
	}
	return places;
}

/** Whether a stem fits a condition, at its end for a suffix and its start for a prefix. */
export function fits(stem: string, condition: Condition | null, atEnd: boolean): boolean {
	if (!condition) return true;
	if (stem.length < condition.length) return false;
	const from = atEnd ? stem.length - condition.length : 0;
	return condition.every(
		(place, i) => !place || place.letters.includes(stem[from + i]) !== place.not
	);
}

export function readAffixes(text: string, encoding = 'utf-8'): AffixFile {
	const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
	const style = /^\s*FLAG\s+(\S+)/m.exec(text)?.[1].toLowerCase() ?? '';
	const inBytes = encoding === 'utf-8';
	const aliases: Flags[] = [];
	const plainFlags = flagReader(style, inBytes, []);
	for (const line of lines) {
		const [name, value] = line.trim().split(/\s+/);
		// The first line of the table is how many follow it.
		if (name === 'AF' && value) aliases.push(plainFlags(value));
	}
	aliases.shift();
	const readFlags = flagReader(style, inBytes, aliases);
	const oneFlag = (value: string): number => plainFlags(value).values().next().value ?? 0;

	const file: AffixFile = {
		encoding,
		readFlags,
		prefixes: new Map(),
		suffixes: new Map(),
		longestPrefix: 0,
		longestSuffix: 0,
		complexPrefixes: false,
		fullStrip: false,
		try: '',
		keyboard: 'qwertyuiop|asdfghjkl|zxcvbnm'.split('|'),
		replacements: [],
		related: [],
		input: [],
		output: [],
		ignore: '',
		breaks: ['-', '^-', '-$'],
		checkSharpS: false,
		language: '',
		noSplitSuggestions: false,
		flag: Object.fromEntries(Object.values(FLAG_NAMES).map((name) => [name, 0])) as Record<
			FlagName,
			number
		>,
		compound: {
			min: 3,
			max: 0,
			rules: [],
			patterns: [],
			checkDuplicate: false,
			checkCase: false,
			checkTriple: false,
			simplifiedTriple: false,
			checkReplacements: false,
			moreSuffixes: false,
			syllableMax: 0,
			vowels: ''
		}
	};
	const { compound } = file;
	// An affix's first line says whether it crosses; the ones after it say what it does.
	const crossing = new Map<string, boolean>();
	// Tables open with a line that counts their entries.
	const opened = new Set<string>();
	let affixes = 0;

	for (const line of lines) {
		const [name, ...values] = line.trim().split(/\s+/);
		const value = values[0];
		if (!name || name[0] === '#') continue;
		if (name in FLAG_NAMES && value) {
			file.flag[FLAG_NAMES[name as keyof typeof FLAG_NAMES]] = oneFlag(value);
			continue;
		}
		if (name === 'PFX' || name === 'SFX') {
			const key = name + value;
			if (!crossing.has(key)) {
				crossing.set(key, values[1] === 'Y');
				continue;
			}
			if (values.length < 3 || ++affixes > MOST_AFFIXES) continue;
			const [letters, flags = ''] = values[2].split('/');
			const strip = values[1] === '0' ? '' : values[1];
			const add = letters === '0' ? '' : without(letters, file.ignore);
			const affix: Affix = {
				flag: oneFlag(value),
				cross: crossing.get(key)!,
				strip,
				add,
				condition: readCondition(values[3]?.startsWith('#') ? '' : (values[3] ?? '')),
				flags: readFlags(flags)
			};
			const table = name === 'PFX' ? file.prefixes : file.suffixes;
			const same = table.get(add);
			if (same) same.push(affix);
			else table.set(add, [affix]);
			if (name === 'PFX') file.longestPrefix = Math.max(file.longestPrefix, add.length);
			else file.longestSuffix = Math.max(file.longestSuffix, add.length);
			continue;
		}
		switch (name) {
			case 'TRY':
				file.try = value ?? '';
				break;
			case 'KEY':
				file.keyboard = (value ?? '').split('|').filter(Boolean);
				break;
			case 'IGNORE':
				file.ignore = value ?? '';
				break;
			case 'LANG':
				file.language = (value ?? '').split('_')[0].toLowerCase();
				break;
			case 'FULLSTRIP':
				file.fullStrip = true;
				break;
			case 'COMPLEXPREFIXES':
				file.complexPrefixes = true;
				break;
			case 'CHECKSHARPS':
				file.checkSharpS = true;
				break;
			case 'NOSPLITSUGS':
				file.noSplitSuggestions = true;
				break;
			case 'COMPOUNDMIN':
				compound.min = Math.max(1, Number(value) || 1);
				break;
			case 'COMPOUNDWORDMAX':
				compound.max = Number(value) || 0;
				break;
			case 'COMPOUNDSYLLABLE':
				compound.syllableMax = Number(value) || 0;
				compound.vowels = values[1] ?? 'aeiouAEIOU';
				break;
			case 'COMPOUNDMORESUFFIXES':
				compound.moreSuffixes = true;
				break;
			case 'CHECKCOMPOUNDDUP':
				compound.checkDuplicate = true;
				break;
			case 'CHECKCOMPOUNDCASE':
				compound.checkCase = true;
				break;
			case 'CHECKCOMPOUNDTRIPLE':
				compound.checkTriple = true;
				break;
			case 'SIMPLIFIEDTRIPLE':
				compound.simplifiedTriple = true;
				break;
			case 'CHECKCOMPOUNDREP':
				compound.checkReplacements = true;
				break;
			case 'REP':
			case 'MAP':
			case 'BREAK':
			case 'ICONV':
			case 'OCONV':
			case 'COMPOUNDRULE':
			case 'CHECKCOMPOUNDPATTERN':
				if (!opened.has(name)) {
					opened.add(name);
					if (name === 'BREAK') file.breaks = [];
				} else if (value) readEntry(file, name, values, oneFlag, style);
		}
	}
	return file;
}

function readEntry(
	file: AffixFile,
	table: string,
	[first, second = '', third = '']: string[],
	oneFlag: (value: string) => number,
	style: string
) {
	switch (table) {
		case 'REP': {
			const atStart = first[0] === '^';
			const atEnd = first.length > 1 && first.endsWith('$');
			const from = first.slice(atStart ? 1 : 0, atEnd ? -1 : undefined);
			if (from)
				file.replacements.push({
					from: from.replaceAll('_', ' '),
					to: second.replaceAll('_', ' '),
					atStart,
					atEnd
				});
			break;
		}
		case 'MAP':
			file.related.push(
				Array.from(first.matchAll(/\(([^)]*)\)|./gsu), (part) => part[1] ?? part[0])
			);
			break;
		case 'BREAK':
			file.breaks.push(first);
			break;
		case 'ICONV':
			file.input.push([first, second === '0' ? '' : second]);
			break;
		case 'OCONV':
			file.output.push([first, second === '0' ? '' : second]);
			break;
		case 'COMPOUNDRULE': {
			const parts =
				style === 'long' || style === 'num'
					? first.matchAll(/\(([^)]*)\)([*?]?)/g)
					: first.matchAll(/(.)([*?]?)/gsu);
			file.compound.rules.push(
				Array.from(parts, (part) => ({
					flag: oneFlag(part[1]),
					repeat: part[2] as Rule['repeat']
				}))
			);
			break;
		}
		case 'CHECKCOMPOUNDPATTERN': {
			const [end, endFlag] = first.split('/');
			const [start, startFlag] = second.split('/');
			file.compound.patterns.push({
				end: end === '0' ? '' : end,
				endFlag: endFlag ? oneFlag(endFlag) : 0,
				start,
				startFlag: startFlag ? oneFlag(startFlag) : 0,
				replacement: third
			});
		}
	}
}

export function without(text: string, letters: string): string {
	if (!letters) return text;
	return Array.from(text)
		.filter((one) => !letters.includes(one))
		.join('');
}

/** Puts one spelling of letters for another, the longest that fits at each place. */
export function convert(text: string, table: [string, string][]): string {
	if (!table.some(([from]) => text.includes(from.replace(/^_|_$/g, '')))) return text;
	let out = '';
	for (let at = 0; at < text.length;) {
		let best: [string, string] | null = null;
		let length = 0;
		for (const entry of table) {
			const atStart = entry[0].length > 1 && entry[0][0] === '_';
			const atEnd = entry[0].length > 1 && entry[0].endsWith('_');
			const from = entry[0].slice(atStart ? 1 : 0, atEnd ? -1 : undefined);
			if (from.length <= length || !text.startsWith(from, at)) continue;
			if ((atStart && at > 0) || (atEnd && at + from.length < text.length)) continue;
			best = entry;
			length = from.length;
		}
		out += best ? best[1] : text[at];
		at += best ? length : 1;
	}
	return out;
}
