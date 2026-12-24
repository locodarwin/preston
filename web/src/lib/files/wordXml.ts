// An XML part of a Word file written anew, for docx-preview, which puts much of what it
// reads into CSS as it is. So nothing gets there but what it can be: a color is six
// hexadecimal digits, a length is a number no larger than Word's own, a name has letters
// and digits. What is not is left out, and with it everything that shows nowhere, such as
// comments. The same is looked at again as it is drawn (drawWord.ts).
import { OfficeError } from './office';
import { walk } from './xml';

/** How much of a part's XML there may be, all parts together, and what is left of it. */
export interface Room {
	elements: number;
	letters: number;
	turns: number;
}
export interface XmlLimits {
	depth: number;
	/** The letters in one paragraph, and how often the direction of its text may change. */
	paragraph: number;
	turns: number;
	levels: number;
	rules: number;
}

/** The namespace that docx-preview knows Word's own elements by. */
const OWN = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
/** Word's longest length, 22 inches, in twentieths of a point, and in the units of drawings. */
const FAR = 31_680;
const FAR_DRAWN = FAR * 635;
/** The most of a number in points, pixels or percent. */
const FAR_POINTS = 2_000;

/** The lengths, by attribute. */
const LENGTHS = new Set(
	'w h left right start end firstLine hanging before after line top bottom header footer gutter space pos leftFromText rightFromText topFromText bottomFromText tblpX tblpY defaultTabStop'.split(
		' '
	)
);
const DRAWN_LENGTHS = new Set('cx cy x y weight'.split(' '));
/** The most that a number may be in an element's val. */
const VALS: Record<string, number> = {
	// In half points: 500 points.
	...{ sz: 1_000, szCs: 1_000, position: 1_000 },
	...{ trHeight: FAR, defaultTabStop: FAR },
	...{ gridSpan: 63, gridBefore: 63, gridAfter: 63, ilvl: 8, start: 32_767, numId: 1e9 }
};
/** The most columns of a page. Word has 45, but text in so narrow ones takes a browser long. */
const COLUMNS = 8;
/** Elements whose val names a style. */
const STYLES = new Set(
	'pStyle rStyle tblStyle basedOn next link numStyleLink styleLink'.split(' ')
);
const FONTS = new Set('ascii hAnsi eastAsia cs typeface font'.split(' '));
/** Attributes that are words, and get into no CSS: names, places in the document, IDs of relations. */
const WORDS = new Set(
	'name anchor id embed link pict descr title date author initials begChr endChr sepChr'.split(' ')
);
const COLORS =
	/^(auto|black|blue|cyan|dark(Blue|Cyan|Gray|Green|Magenta|Red|Yellow)|green|lightGray|magenta|none|red|white|yellow)$/;
/** Text that runs from right to left, with what lies between its words, and marks of either direction. */
const TURNS =
	/[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}][\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff} .,:;!?"'()-]*|[\u200e\u200f\u061c]/gu;
/** Marks that turn a stretch of text, one within another. No paragraph that someone wrote has many. */
const STRETCHES = /[\u202a-\u202e\u2066-\u2069]/g;
const MOST_STRETCHES = 20;
/**
 * A word of more letters than this has a place to break it put in, which shows nowhere: a
 * browser shapes a word anew, all of it, for every line that it goes over.
 */
const WORD_LETTERS = 300;
/** Letters that a line can end between as it is: Chinese, Japanese, Korean, Thai, Khmer and the like. */
const FREE =
	'\\s\\u0e00-\\u0eff\\u1000-\\u109f\\u1780-\\u17ff\\u2e80-\\u9fff\\uac00-\\ud7af\\uff00-\\uffef';
const PIECES = new RegExp(`[${FREE}]+|[^${FREE}]{1,50}`, 'gu');
const LAST_WORD = new RegExp(`[${FREE}][^${FREE}]*$`, 'u');
const HAS_FREE = new RegExp(`[${FREE}]`, 'u');
/** An element has no more attributes than this. */
const ATTRIBUTES = 60;
/** What XML can't hold. */
const NO_XML =
	// eslint-disable-next-line no-control-regex
	/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

export const escape = (s: string) =>
	s
		.replace(NO_XML, '')
		.replace(
			/[&<>"]/g,
			(c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c as '&']
		);

const local = (name: string) => name.slice(name.indexOf(':') + 1);
const near = (n: number, most: number) => String(Math.max(-most, Math.min(most, n)));

/** A color as docx-preview takes one, or null. */
function color(v: string): string | null {
	const hex = /^#?([0-9a-f]{6})$/i.exec(v.trim());
	return hex ? hex[1] : COLORS.test(v) ? v : null;
}
/** A color of an older drawing, which is put in as it is: "#4472c4 [3204]", or a name. */
export const drawnColor = (v: string): string | null =>
	/^(#[0-9a-f]{3}([0-9a-f]{3})?|[a-z]{3,24})(?=$| )/i.exec(v.trim())?.[0] ?? null;

/** The parts of an older drawing's style that say where it is and how large. */
export function drawnStyle(v: string): string {
	const out: string[] = [];
	for (const part of v.split(';')) {
		const [, key = '', value = ''] = /^\s*([a-z-]+)\s*:\s*([\w.-]+)\s*$/.exec(part) ?? [];
		if (key === 'position' && /^(absolute|relative)$/.test(value)) out.push(`${key}:${value}`);
		const [, n = '', unit = ''] = /^(-?\d{0,9}(?:\.\d+)?)(pt|px|in|cm|mm)?$/.exec(value) ?? [];
		if (/^(left|top|width|height|margin-left|margin-top)$/.test(key) && n)
			out.push(
				// Without a unit it is one of the drawing's own, which CSS knows nothing of.
				`${key}:${near(Number(n), !unit ? FAR_DRAWN : /^(in|cm|mm)$/.test(unit) ? 100 : FAR_POINTS)}${unit}`
			);
	}
	return out.join(';');
}

/** What an attribute may say, or null for one that is left out. `drawn` in an older drawing (VML). */
export function safeValue(el: string, name: string, v: string, drawn = false): string | null {
	if (name === 'style') return drawn ? drawnStyle(v) : null;
	if (/^(fill|stroke)color$/.test(name) || (drawn && name === 'color')) return drawnColor(v);
	if (name === 'color' || name === 'fill' || name === 'lastClr') return color(v);
	if (name === 'styleId' || (name === 'val' && STYLES.has(el)))
		return v.replace(/[^\p{L}\p{N}_ .&-]/gu, '_').slice(0, 100);
	if (FONTS.has(name)) return v.replace(/[^\p{L}\p{N}_ .+-]/gu, '').slice(0, 100);
	if (WORDS.has(name)) return v.slice(0, 300);
	if (name === 'val') {
		if (/^(color|highlight|srgbClr)$/.test(el)) return color(v);
		// The nine numbers of a list and what is between them.
		if (el === 'lvlText') return v.replace(/["\\\r\n\f]/g, '').slice(0, 60);
		if (/^(name|chr|begChr|endChr|sepChr)$/.test(el)) return v.slice(0, 300);
	}
	const [, n, unit] = /^([-+]?\d{1,15}(?:\.\d{1,15})?)(pt|px|%|in|cm|mm|pc|pi)?$/.exec(v) ?? [];
	if (n !== undefined) {
		const is = Number(n);
		if (unit) return near(is, FAR_POINTS) + unit;
		if (name === 'val' && el in VALS) return near(is, VALS[el]);
		if (name === 'num' && el === 'cols') return near(is, COLUMNS);
		// How much of a picture is cut off, of 100,000: with all of it nothing would be left.
		if (el === 'srcRect') return near(is, 90_000);
		if (LENGTHS.has(name)) return near(is, FAR);
		if (DRAWN_LENGTHS.has(name)) return near(is, FAR_DRAWN);
		return v;
	}
	if (/^[\w.+\-%#, ]{0,64}$/.test(v)) return v;
	// docx-preview counts on some of these being there.
	return name === 'val' ? v.replace(/[^\p{L}\p{N}_ .,%#+-]/gu, '_').slice(0, 100) : null;
}

/**
 * A part as docx-preview is to have it. Counts what is in it, and refuses it where that is
 * more than can be drawn in time. Also gives how often it refers to something by an ID.
 */
export function safeXml(
	xml: string,
	kind: string,
	left: Room,
	limits: XmlLimits
): { xml: string; uses: number } {
	const out: string[] = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'];
	const open: { name: string; written: string }[] = [];
	/** What each paragraph that is open has so far: one can be in another. Any prefix will do,
	 * as docx-preview looks at none. */
	const paragraphs: { letters: number; turns: number; stretches: number; word: number }[] = [];
	const turned = (n: number) => {
		const p = paragraphs.at(-1);
		if ((left.turns -= n) < 0 || (p && (p.turns += n) > limits.turns))
			throw new OfficeError('large');
	};
	/** The prefixes of Word's own elements, and of its older drawings. */
	const own = new Set(['w']);
	const older = new Set(['v']);
	let uses = 0;
	const seen = {
		// How many levels each kind of list has, and which of them each list uses.
		levels: new Map<string, number>(),
		uses: [] as string[],
		styles: new Map<string, { own: number; link: string }>(),
		at: '',
		style: undefined as { own: number; link: string } | undefined
	};
	/** Text with a place to break in every very long word, also one that goes over many elements. */
	function breakable(s: string, p: { word: number }): string {
		if (p.word + s.length <= WORD_LETTERS) {
			const space = LAST_WORD.exec(s);
			p.word = space ? s.length - space.index - 1 : p.word + s.length;
			return s;
		}
		return s.replace(PIECES, (part) => {
			if (HAS_FREE.test(part)) {
				p.word = 0;
				return part;
			}
			if ((p.word += part.length) <= WORD_LETTERS) return part;
			p.word = part.length;
			return `\u200b${part}`;
		});
	}
	/** Counts the lists of a file and the rules its styles come to. */
	function count(name: string, a: Record<string, string>) {
		const val = a.val ?? '';
		if (kind === 'numbering') {
			if (name === 'abstractNum') seen.at = a.abstractNumId ?? '';
			else if (name === 'lvl') seen.levels.set(seen.at, (seen.levels.get(seen.at) ?? 0) + 1);
			else if (name === 'abstractNumId') seen.uses.push(val);
		} else if (kind === 'styles') {
			if (name === 'style')
				seen.styles.set(a.styleId || `${seen.styles.size}`, (seen.style = { own: 0, link: '' }));
			else if (name === 'link' && seen.style) seen.style.link = val;
			else if (/^(pPr|rPr|tblPr|tcPr)$/.test(name) && seen.style) seen.style.own++;
		}
	}
	walk(xml, {
		open(name, attrs, _empty, prefix) {
			if (--left.elements < 0 || open.length >= limits.depth) throw new OfficeError('large');
			for (const [key, v] of Object.entries(attrs)) {
				if (key !== 'xmlns' && !key.startsWith('xmlns:')) continue;
				const as = key.slice(6);
				if (v.includes('wordprocessingml') && v.endsWith('/main')) own.add(as);
				else own.delete(as);
				if (v === 'urn:schemas-microsoft-com:vml') older.add(as);
			}
			// One element holds all the others.
			if (!open.length && out.length > 1) throw new OfficeError('unreadable');
			if (!/^[A-Za-z_][\w.-]*$/.test(name)) throw new OfficeError('unreadable');
			const a: Record<string, string> = {};
			let room = ATTRIBUTES;
			for (const [key, v] of Object.entries(attrs)) {
				const at = local(key);
				if (/^xml(ns)?(:|$)/.test(key) || at in a || !/^[A-Za-z_][\w.-]*$/.test(at)) continue;
				const safe = safeValue(name, at, v, older.has(prefix));
				if (safe !== null) a[at] = safe;
				if (--room < 0) break;
				if (/^(id|embed|link|pict)$/.test(at) && key.includes(':')) uses++;
			}
			count(name, a);
			if (name === 'p') paragraphs.push({ letters: 0, turns: 0, stretches: 0, word: 0 });
			if (name === 'rtl' || name === 'bidi') turned(1);
			const written = own.has(prefix) ? name : `x:${name}`;
			const root = open.length ? '' : ` xmlns="${OWN}" xmlns:x="x"`;
			const all = Object.entries(a).map(([k, v]) => ` ${k}="${escape(v)}"`);
			out.push(`<${written}${root}${all.join('')}>`);
			open.push({ name, written });
		},
		close(name) {
			const last = open.pop();
			if (last?.name !== name) throw new OfficeError('unreadable');
			if (name === 'p') paragraphs.pop();
			out.push(`</${last.written}>`);
		},
		text(s) {
			const isText = /^(t|delText)$/.test(open.at(-1)?.name ?? '');
			// Between the elements there are only a few words of a drawing's, such as where it is.
			if (!isText && !(s = s.trim().slice(0, 100))) return;
			if (!open.length) throw new OfficeError('unreadable');
			if ((left.letters -= s.length) < 0) throw new OfficeError('large');
			const p = paragraphs.at(-1);
			if (p && (p.letters += s.length) > limits.paragraph) throw new OfficeError('large');
			turned(s.match(TURNS)?.length ?? 0);
			const kept = s.replace(STRETCHES, (c) => (p && ++p.stretches <= MOST_STRETCHES ? c : ''));
			out.push(escape(p ? breakable(kept, p) : kept));
		}
	});
	if (open.length || out.length < 2) throw new OfficeError('unreadable');
	const levels = seen.uses.reduce((n, id) => n + (seen.levels.get(id) ?? 0), 0);
	let rules = 0;
	for (const s of seen.styles.values()) rules += s.own + (seen.styles.get(s.link)?.own ?? 0);
	if (levels > limits.levels || rules > limits.rules) throw new OfficeError('large');
	return { xml: out.join(''), uses };
}
