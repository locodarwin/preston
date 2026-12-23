// A Hunspell dictionary: a word list, and the rules that make a language's
// other words from it. Words are taken apart rather than every form being
// written out, so a language with thousands of forms for each stem still
// loads in a moment and takes little memory. hunspell.spec.ts holds it to
// answers from Hunspell itself.

import {
	convert,
	decode,
	encodingOf,
	fits,
	readAffixes,
	without,
	type Affix,
	type AffixFile,
	type Flags,
	type Rule
} from './affixes.js';
import { capital, caseOf, lowerCase, upperCase, type Case } from './letters.js';

const LONGEST_WORD = 100;
// How many ways of cutting a word into others are tried before giving up on it.
const MOST_CUTS = 20_000;

// Where a piece stands: a word of its own, or in a compound.
type Place = 'whole' | 'begin' | 'middle' | 'end';

// One way of taking a piece apart: a stem from the list and what was put on it.
interface Form {
	stem: string;
	flags: Flags;
	prefixes: Affix[];
	suffixes: Affix[];
}

interface Part extends Form {
	text: string;
}

interface Asked {
	// The case of the word as written, before any of it was lowered.
	written: Case;
	// Suggestions leave out words the dictionary accepts but does not offer.
	offering: boolean;
	cutsLeft: number;
}

export class Dictionary {
	readonly affixes: AffixFile;
	readonly words = new Map<string, Flags | Flags[]>();
	// Words with capitals inside, by how they look with only the first one:
	// "MCDONALD" is right though the list has "McDonald", "Mcdonald" is not.
	#shouted = new Map<string, Flags[]>();

	constructor(aff: Uint8Array, dic: Uint8Array) {
		const encoding = encodingOf(aff);
		this.affixes = readAffixes(decode(aff, encoding), encoding);
		this.addList(decode(dic, encoding));
	}

	/** Adds the lines of a .dic file. The first may be a count of the rest. */
	addList(text: string) {
		const { ignore, readFlags } = this.affixes;
		const lines = text.replace(/^\uFEFF/, '').split('\n');
		for (let i = /^\s*\d+\s*$/.test(lines[0]) ? 1 : 0; i < lines.length; i++) {
			// Grammar notes follow a tab, or a space and a tag of two letters.
			const line = lines[i].replace(/\t.*|\s+[a-z]{2}:.*|\s+$/s, '');
			if (!line || line[0] === '#') continue;
			let slash = line.indexOf('/', 1);
			while (slash > 0 && line[slash - 1] === '\\') slash = line.indexOf('/', slash + 1);
			const word = (slash < 0 ? line : line.slice(0, slash)).replaceAll('\\/', '/');
			this.add(without(word, ignore), readFlags(slash < 0 ? '' : line.slice(slash + 1)));
		}
	}

	add(word: string, flags: Flags) {
		const { language, flag } = this.affixes;
		const known = this.words.get(word);
		if (!known) this.words.set(word, flags);
		else if (Array.isArray(known)) known.push(flags);
		else this.words.set(word, [known as Flags, flags]);
		if (word === word.toLowerCase()) return;
		const written = caseOf(word, language);
		if (flag.forbidden && flags.has(flag.forbidden)) return;
		if (written === 'mixed' || (written === 'all' && flags.size > 0)) {
			const key = capital(lowerCase(word, language), language);
			const same = this.#shouted.get(key);
			if (same) same.push(flags);
			else this.#shouted.set(key, [flags]);
		}
	}

	/** Whether a word is spelled right. */
	check(word: string, offering = false): boolean {
		const { input, ignore, breaks } = this.affixes;
		const text = without(convert(word, input), ignore);
		if (!text) return true;
		if (text.length > LONGEST_WORD) return false;
		if (/^\d+([.,-]\d+)*$/.test(text)) return true;
		return this.#checkBroken(text, breaks, offering, 0);
	}

	#checkBroken(text: string, breaks: string[], offering: boolean, depth: number): boolean {
		if (this.#checkCase(text, offering)) return true;
		if (depth > 9) return false;
		const again = (part: string) => this.#checkBroken(part, breaks, offering, depth + 1);
		for (const at of breaks) {
			if (at.length > 1 && at[0] === '^') {
				if (
					text.length >= at.length &&
					text.startsWith(at.slice(1)) &&
					again(text.slice(at.length - 1))
				)
					return true;
			} else if (at.length > 1 && at.endsWith('$')) {
				const mark = at.slice(0, -1);
				if (text.length > mark.length && text.endsWith(mark) && again(text.slice(0, -mark.length)))
					return true;
			} else {
				const found = text.indexOf(at, 1);
				if (found > 0 && found + at.length < text.length)
					return again(text.slice(0, found)) && again(text.slice(found + at.length));
			}
		}
		return false;
	}

	#checkCase(word: string, offering: boolean): boolean {
		const { language, checkSharpS, flag } = this.affixes;
		const written = caseOf(word, language);
		const asked: Asked = { written, offering, cutsLeft: MOST_CUTS };
		const known = (text: string) => this.#known(text, asked);
		// A word listed as wrong is wrong, whatever its parts or its case allow.
		if (this.#forbidden(word)) return false;
		if (known(word)) return true;
		if (written !== 'first' && written !== 'all') return false;
		// A word that must keep its case is wrong in any other.
		const loose = (text: string) => this.#known(text, asked, flag.keepCase);
		const lower = lowerCase(word, language);
		if (written === 'all') {
			// "L'AMOUR", "SANT'ELIA": capitals on both sides of the apostrophe.
			const mark = lower.indexOf("'");
			if (mark > 0 && mark < lower.length - 1) {
				const rest = capital(lower.slice(mark + 1), language);
				const start = lower.slice(0, mark + 1);
				if (known(start + rest) || known(capital(start, language) + rest)) return true;
			}
			if (checkSharpS && lower.includes('ss') && this.#sharp(lower, known)) return true;
			if (loose(capital(lower, language))) return true;
		}
		return loose(lower);
	}

	/** "STRASSE" may be "straße": every way of reading its double s. */
	#sharp(lower: string, known: (text: string) => boolean, from = 0, left = 5): boolean {
		const at = left > 0 ? lower.indexOf('ss', from) : -1;
		if (at < 0)
			return lower.includes('ß') && (known(lower) || known(capital(lower, this.affixes.language)));
		return (
			this.#sharp(lower.slice(0, at) + 'ß' + lower.slice(at + 2), known, at + 1, left - 1) ||
			this.#sharp(lower, known, at + 2, left - 1)
		);
	}

	#known(word: string, asked: Asked, refused = 0): boolean {
		const { flag, compound } = this.affixes;
		if (this.#forbidden(word)) return false;
		const right = (form: Form) =>
			!(refused && form.flags.has(refused)) &&
			!(asked.offering && flag.noSuggest && form.flags.has(flag.noSuggest)) &&
			!(flag.onlyInCompound && has(form, flag.onlyInCompound));
		if (this.#forms(word, 'whole', asked, right)) return true;
		if (flag.compound || flag.compoundBegin) {
			if (word.length >= compound.min * 2 && this.#compound(word, asked, [])) return true;
		}
		return compound.rules.length > 0 && this.#byRule(word, 0, null, asked);
	}

	#forbidden(word: string): boolean {
		const { forbidden } = this.affixes.flag;
		const listed = forbidden ? this.words.get(word) : undefined;
		if (!listed) return false;
		return (Array.isArray(listed) ? listed[0] : (listed as Flags)).has(forbidden);
	}

	#stems(word: string, asked: Asked): Flags[] {
		const found = this.words.get(word);
		const listed = !found ? [] : Array.isArray(found) ? found : [found as Flags];
		const shouted = asked.written === 'all' ? this.#shouted.get(word) : undefined;
		return shouted ? [...listed, ...shouted] : listed;
	}

	/** Goes through the ways of taking a piece apart until one is accepted. */
	#forms(word: string, place: Place, asked: Asked, accept: (form: Form) => boolean): boolean {
		const { flag, complexPrefixes } = this.affixes;
		const { needAffix, circumfix, forbidden } = flag;
		const consider = (stem: string, wanted: Affix[], prefixes: Affix[], suffixes: Affix[]) => {
			for (const flags of this.#stems(stem, asked)) {
				if (forbidden && flags.has(forbidden)) continue;
				// The affix next to the stem is one the stem takes, or one the affix
				// on its other end brings with it.
				if (
					!wanted.every(
						(affix) =>
							flags.has(affix.flag) ||
							(prefixes.includes(affix) ? suffixes : prefixes).some((other) =>
								other.flags.has(affix.flag)
							)
					)
				)
					continue;
				const put = [...prefixes, ...suffixes];
				if (
					needAffix &&
					(put.length === 0
						? flags.has(needAffix)
						: put.every((affix) => affix.flags.has(needAffix)))
				)
					continue;
				if (
					circumfix &&
					prefixes.some((affix) => affix.flags.has(circumfix)) !==
						suffixes.some((affix) => affix.flags.has(circumfix))
				)
					continue;
				if (accept({ stem, flags, prefixes, suffixes })) return true;
			}
			return false;
		};
		const suffixed = (text: string, prefixes: Affix[]): boolean =>
			this.#strip(text, false, place, (outer, rest) => {
				if (prefixes.some((prefix) => !prefix.cross) || (prefixes.length > 0 && !outer.cross))
					return false;
				return (
					consider(rest, [...prefixes, outer], prefixes, [outer]) ||
					(!complexPrefixes &&
						this.#strip(
							rest,
							false,
							place,
							(inner, stem) =>
								inner.flags.has(outer.flag) &&
								consider(stem, [...prefixes, inner], prefixes, [inner, outer])
						))
				);
			});
		return (
			consider(word, [], [], []) ||
			suffixed(word, []) ||
			this.#strip(
				word,
				true,
				place,
				(outer, rest) =>
					consider(rest, [outer], [outer], []) ||
					suffixed(rest, [outer]) ||
					(complexPrefixes &&
						this.#strip(
							rest,
							true,
							place,
							(inner, stem) =>
								inner.flags.has(outer.flag) &&
								(consider(stem, [inner], [outer, inner], []) || suffixed(stem, [inner]))
						))
			)
		);
	}

	/** Takes each affix a piece could have off it. */
	#strip(
		word: string,
		front: boolean,
		place: Place,
		then: (affix: Affix, stem: string) => boolean
	): boolean {
		const { prefixes, suffixes, longestPrefix, longestSuffix, fullStrip, flag } = this.affixes;
		const table = front ? prefixes : suffixes;
		const most = Math.min(front ? longestPrefix : longestSuffix, word.length - (fullStrip ? 0 : 1));
		// In a compound an affix belongs on the outside, unless it says otherwise.
		const inside = place !== 'whole' && (front ? place !== 'begin' : place !== 'end');
		for (let length = 0; length <= most; length++) {
			const cut = front ? length : word.length - length;
			const found = table.get(front ? word.slice(0, cut) : word.slice(cut));
			if (!found) continue;
			const rest = front ? word.slice(cut) : word.slice(0, cut);
			for (const affix of found) {
				if (inside && !(flag.compoundPermit && affix.flags.has(flag.compoundPermit))) continue;
				if (place !== 'whole' && flag.compoundForbid && affix.flags.has(flag.compoundForbid))
					continue;
				const stem = front ? affix.strip + rest : rest + affix.strip;
				if (fits(stem, affix.condition, !front) && then(affix, stem)) return true;
			}
		}
		return false;
	}

	/** Whether the rest of a word is made of others, put together by their flags. */
	#compound(rest: string, asked: Asked, before: Part[]): boolean {
		const { compound, flag } = this.affixes;
		const joins = (form: Form, place: number) =>
			(flag.compound && has(form, flag.compound)) || (place && has(form, place));
		if (before.length > 0) {
			const ends = this.#forms(rest, 'end', asked, (form) => {
				if (!joins(form, flag.compoundEnd)) return false;
				if (flag.forceUpper && has(form, flag.forceUpper) && asked.written === 'none') return false;
				const parts = [...before, { ...form, text: rest }];
				return this.#joined(parts) && this.#shortEnough(parts);
			});
			if (ends) return true;
		}
		if (compound.max && !compound.syllableMax && before.length + 1 >= compound.max) return false;
		if (rest.length < compound.min * 2) return false;
		const place: Place = before.length > 0 ? 'middle' : 'begin';
		for (let cut = compound.min; cut <= rest.length - compound.min; cut++) {
			if (--asked.cutsLeft < 0) return false;
			const text = rest.slice(0, cut);
			const seen = new Set<Flags>();
			const found = this.#forms(text, place, asked, (form) => {
				if (!joins(form, place === 'begin' ? flag.compoundBegin : flag.compoundMiddle))
					return false;
				if (flag.compoundForbid && has(form, flag.compoundForbid)) return false;
				// The same stem read two ways leads to the same rest.
				if (form.prefixes.length + form.suffixes.length === 0) {
					if (seen.has(form.flags)) return false;
					seen.add(form.flags);
				}
				const parts = [...before, { ...form, text }];
				if (!this.#joined(parts)) return false;
				if (this.#compound(rest.slice(cut), asked, parts)) return true;
				// "Schiffahrt" is "Schiff" and "Fahrt", with one f of three left out.
				return (
					compound.simplifiedTriple &&
					text.length > 1 &&
					text.at(-1) === text.at(-2) &&
					this.#compound(text.at(-1) + rest.slice(cut), asked, parts)
				);
			});
			if (found) return true;
		}
		return false;
	}

	/** Whether the last two parts may stand side by side. */
	#joined(parts: Part[]): boolean {
		if (parts.length < 2) return true;
		const { compound } = this.affixes;
		const left = parts[parts.length - 2];
		const right = parts[parts.length - 1];
		if (compound.checkDuplicate && left.text === right.text) return false;
		if (compound.checkCase) {
			const ends = [left.text.at(-1)!, right.text[0]];
			if (!ends.includes('-') && ends.some((one) => one !== one.toLowerCase())) return false;
		}
		if (compound.checkTriple) {
			const near = left.text.slice(-2) + '|' + right.text.slice(0, 2);
			if (/(.)\1\|\1|(.)\|\2\2/su.test(near)) return false;
		}
		for (const pattern of compound.patterns) {
			if (
				left.text.endsWith(pattern.end) &&
				right.text.startsWith(pattern.start) &&
				(!pattern.endFlag || left.flags.has(pattern.endFlag)) &&
				(!pattern.startFlag || right.flags.has(pattern.startFlag)) &&
				!pattern.replacement
			)
				return false;
		}
		if (compound.checkReplacements) {
			// Two words that together look like a mistake for one are that mistake.
			const both = left.text + right.text;
			for (const { from, to } of this.affixes.replacements)
				for (let at = both.indexOf(from); at >= 0; at = both.indexOf(from, at + 1))
					if (this.words.has(both.slice(0, at) + to + both.slice(at + from.length))) return false;
		}
		return true;
	}

	#shortEnough(parts: Part[]): boolean {
		const { compound, flag } = this.affixes;
		if (!compound.max) return true;
		const roots = parts.filter((part) => flag.compoundRoot && part.flags.has(flag.compoundRoot));
		if (parts.length + roots.length <= compound.max) return true;
		if (!compound.syllableMax) return false;
		const letters = parts.map((part) => part.text).join('');
		const syllables = Array.from(letters).filter((one) => compound.vowels.includes(one)).length;
		return syllables <= compound.syllableMax;
	}

	/**
	 * Whether a word is made of listed words in an order the dictionary gives,
	 * such as "21" and "st" but not "21" and "th". States are places in the
	 * rules the parts so far could have reached.
	 */
	#byRule(rest: string, count: number, states: [Rule[], number][] | null, asked: Asked): boolean {
		const { compound } = this.affixes;
		const from = states ?? compound.rules.flatMap((rule) => reach(rule, 0));
		if (rest === '') return count > 1 && from.some(([rule, at]) => at === rule.length);
		if (compound.max && count >= compound.max) return false;
		for (let cut = compound.min; cut <= rest.length; cut++) {
			if (cut < rest.length && rest.length - cut < compound.min) continue;
			if (--asked.cutsLeft < 0) return false;
			for (const flags of this.#stems(rest.slice(0, cut), asked)) {
				const next = from.flatMap(([rule, at]) => {
					const item = rule[at];
					if (!item || !flags.has(item.flag)) return [];
					return item.repeat === '*' ? reach(rule, at) : reach(rule, at + 1);
				});
				if (next.length > 0 && this.#byRule(rest.slice(cut), count + 1, next, asked)) return true;
			}
		}
		return false;
	}

	/** Every word a stem makes with its affixes, for finding a better spelling. */
	*grow(stem: string, flags: Flags): Generator<string> {
		const { prefixes, suffixes, flag } = this.affixes;
		if (flag.noSuggest && flags.has(flag.noSuggest)) return;
		if (flag.forbidden && flags.has(flag.forbidden)) return;
		if (flag.onlyInCompound && flags.has(flag.onlyInCompound)) return;
		if (!(flag.needAffix && flags.has(flag.needAffix))) yield stem;
		if (flags.size === 0) return;
		for (const [table, front] of [
			[suffixes, false],
			[prefixes, true]
		] as const)
			for (const same of table.values())
				for (const affix of same) {
					if (!flags.has(affix.flag) || !fits(stem, affix.condition, !front)) continue;
					if (front ? !stem.startsWith(affix.strip) : !stem.endsWith(affix.strip)) continue;
					yield front
						? affix.add + stem.slice(affix.strip.length)
						: stem.slice(0, stem.length - affix.strip.length) + affix.add;
				}
	}

	/** The word in the case it was asked about, if that is how it is written. */
	inCase(word: string, written: Case): string {
		const { language } = this.affixes;
		if (written === 'all') return upperCase(word, language);
		return written === 'first' ? capital(word, language) : word;
	}
}

/** Whether a stem or anything put on it carries a flag. */
function has(form: Form, flag: number): boolean {
	return (
		form.flags.has(flag) ||
		form.suffixes.some((affix) => affix.flags.has(flag)) ||
		form.prefixes.some((affix) => affix.flags.has(flag))
	);
}

/** A place in a rule, and those after it that need nothing before them. */
function reach(rule: Rule[], at: number): [Rule[], number][] {
	const places: [Rule[], number][] = [[rule, at]];
	while (at < rule.length && rule[at].repeat) places.push([rule, ++at]);
	return places;
}
