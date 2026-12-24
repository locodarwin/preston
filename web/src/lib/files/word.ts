// A Word file made ready for docx-preview, which draws it (viewers/WordView.svelte), which
// never sees the file itself: this reads it in a worker, counts what is really in
// it, and writes a new one of only the parts that are drawn, under names of its own. So
// the two can't disagree about what the file says, and nothing else in it, such as macros,
// embedded files, fonts, linked templates or other pages, gets any further.
//
// docx-preview works in the page and can't be interrupted while it reads, so how much it is
// given is limited to what it reads in a second or so. What it draws has limits of its own
// (drawWord.ts).
import { LIMITS, OfficeError, openParts, type Limits } from './office';
import { relations, walk, type Relation } from './xml';

/** Measured in e2e/office.e2e.ts, with the worst file that keeps to them. */
export const WORD_LIMITS = {
	...LIMITS,
	/** The elements of all its XML, how deep they go, and how long it is. */
	elements: 200_000,
	depth: 100,
	xml: 20 << 20,
	/** Its letters, between the elements: a thousand pages have about two million. */
	letters: 2_000_000,
	/** The levels of its lists, each counted for every list that uses it. */
	levels: 5_000,
	/** The groups of rules that its styles come to. */
	rules: 20_000,
	/** What a part refers to, times how often it does: docx-preview looks through all for each. */
	lookups: 20_000_000,
	/** The pixels of one picture, and of all. */
	picture: 40_000_000,
	pictures: 200_000_000
};
export type WordLimits = Limits & typeof WORD_LIMITS;

/** The parts that are drawn, by the last word of how a file refers to them. */
const DRAWN = new Set([
	'styles',
	'numbering',
	'theme',
	'settings',
	'footnotes',
	'endnotes',
	'header',
	'footer'
]);
const ENDINGS: Record<string, string> = {
	'image/png': 'png',
	'image/jpeg': 'jpeg',
	'image/gif': 'gif',
	'image/webp': 'webp'
};
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';

const kindOf = (r: Relation) => r.type.slice(r.type.lastIndexOf('/') + 1);
const folderOf = (path: string) => path.slice(0, path.lastIndexOf('/') + 1);
const relsOf = (path: string) => `${folderOf(path)}_rels/${path.slice(folderOf(path).length)}.rels`;

/** A new Word file of what is drawn of one. */
export async function safeWord(
	bytes: Uint8Array,
	limits: WordLimits = WORD_LIMITS
): Promise<Uint8Array> {
	const parts = openParts(bytes, limits);
	const out = new Map<string, Uint8Array>();
	const left = {
		elements: limits.elements,
		xml: limits.xml,
		letters: limits.letters,
		pixels: limits.pictures
	};
	const names = new Map<string, string>();
	const write = (name: string, text: string) => out.set(name, new TextEncoder().encode(text));

	const top = await parts.text('_rels/.rels');
	const main = [...relations(top ?? '', '').values()].find((r) => kindOf(r) === 'officeDocument');
	const from = main?.target ?? 'word/document.xml';

	/** Copies an XML part, once it is looked over, and what it refers to. */
	async function copy(path: string, name: string, kind: string) {
		names.set(path, name);
		const xml = await parts.text(path);
		if (xml === null) {
			if (kind === 'document') throw new OfficeError('unreadable');
			names.delete(path);
			return;
		}
		if ((left.xml -= xml.length) < 0) throw new OfficeError('large');
		const uses = look(xml, kind, left, limits);
		write(`word/${name}`, xml);
		const rels: string[] = [];
		const refers = relations((await parts.text(relsOf(path))) ?? '', folderOf(path), true);
		if (uses * refers.size > limits.lookups || (left.elements -= refers.size) < 0)
			throw new OfficeError('large');
		for (const [id, r] of refers) {
			const its = kindOf(r);
			let target = '';
			if (r.external) {
				if (its === 'hyperlink') target = safeAddress(r.target) ?? '';
			} else if (its === 'image') target = await picture(r.target);
			else if (kind === 'document' && DRAWN.has(its)) {
				if (!names.has(r.target)) await copy(r.target, `p${names.size}.xml`, its);
				target = names.get(r.target) ?? '';
			}
			if (target)
				rels.push(
					`<Relationship Id="${escape(id)}" Type="${escape(r.type)}" Target="${escape(target)}"${r.external ? ' TargetMode="External"' : ''}/>`
				);
		}
		write(
			`word/_rels/${name}.rels`,
			`${HEAD}<Relationships xmlns="${PACKAGE}/relationships">${rels.join('')}</Relationships>`
		);
	}

	/** Copies a picture of a kind that browsers show, unless it is very large. */
	async function picture(path: string): Promise<string> {
		const known = names.get(path);
		if (known !== undefined) return known;
		names.set(path, '');
		const b = await parts.read(path);
		const its = b && pictureOf(b);
		if (!its) return '';
		const pixels = its.width * its.height;
		if (pixels > limits.picture || (left.pixels -= pixels) < 0) return '';
		const name = `i${names.size}.${ENDINGS[its.mime]}`;
		names.set(path, name);
		out.set(`word/${name}`, b);
		return name;
	}

	await copy(from, 'document.xml', 'document');
	write(
		'_rels/.rels',
		`${HEAD}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="r" Type="${escape(main?.type ?? 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument')}" Target="word/document.xml"/></Relationships>`
	);
	const kinds = Object.entries(ENDINGS).map(
		([mime, end]) => `<Default Extension="${end}" ContentType="${mime}"/>`
	);
	write(
		'[Content_Types].xml',
		`${HEAD}<Types xmlns="${PACKAGE}/content-types">${kinds.join('')}</Types>`
	);
	return stored(out);
}

/**
 * Counts what a part has, and refuses it where that is more than can be drawn in time.
 * Gives how often it refers to something by an ID.
 */
function look(
	xml: string,
	kind: string,
	left: { elements: number; letters: number },
	limits: WordLimits
): number {
	let uses = 0;
	let depth = 0;
	const seen = {
		// How many levels each kind of list has, and which of them each list uses.
		levels: new Map<string, number>(),
		uses: [] as string[],
		styles: new Map<string, { own: number; link: string }>(),
		at: '',
		style: undefined as { own: number; link: string } | undefined
	};
	walk(xml, {
		open(name, a) {
			if (--left.elements < 0 || ++depth > limits.depth) throw new OfficeError('large');
			if (Object.keys(a).some((k) => /:(id|embed|link|pict)$/.test(k))) uses++;
			const val = a['w:val'] ?? Object.entries(a).find(([k]) => k.endsWith(':val'))?.[1] ?? '';
			const of = (key: string) =>
				a[`w:${key}`] ?? Object.entries(a).find(([k]) => k.endsWith(`:${key}`))?.[1] ?? '';
			if (kind === 'numbering') {
				if (name === 'abstractNum') seen.at = of('abstractNumId');
				else if (name === 'lvl') seen.levels.set(seen.at, (seen.levels.get(seen.at) ?? 0) + 1);
				else if (name === 'abstractNumId') seen.uses.push(val);
			} else if (kind === 'styles') {
				if (name === 'style')
					seen.styles.set(
						of('styleId') || `${seen.styles.size}`,
						(seen.style = { own: 0, link: '' })
					);
				else if (name === 'link' && seen.style) seen.style.link = val;
				else if (/^(pPr|rPr|tblPr|tcPr)$/.test(name) && seen.style) seen.style.own++;
			}
		},
		close: () => void depth--,
		text(s) {
			if ((left.letters -= s.length) < 0) throw new OfficeError('large');
		}
	});
	const levels = seen.uses.reduce((n, id) => n + (seen.levels.get(id) ?? 0), 0);
	let rules = 0;
	for (const s of seen.styles.values()) rules += s.own + (seen.styles.get(s.link)?.own ?? 0);
	if (levels > limits.levels || rules > limits.rules) throw new OfficeError('large');
	return uses;
}

/** A link's address, if it leads to a page on the web or to email. Any other is no link. */
export function safeAddress(address: string): string | null {
	try {
		const url = new URL(address);
		return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? url.href : null;
	} catch {
		return null;
	}
}

/** What a picture is by its first bytes, and its size in pixels as it says it, or null. */
export function pictureOf(b: Uint8Array): { mime: string; width: number; height: number } | null {
	const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
	const tag = (at: number) => String.fromCharCode(...b.subarray(at, at + 4));
	try {
		if (v.getUint32(0) === 0x89504e47)
			return { mime: 'image/png', width: v.getUint32(16), height: v.getUint32(20) };
		if (tag(0) === 'GIF8')
			return { mime: 'image/gif', width: v.getUint16(6, true), height: v.getUint16(8, true) };
		if (tag(0) === 'RIFF' && tag(8) === 'WEBP') {
			const mime = 'image/webp';
			if (tag(12) === 'VP8X') {
				const three = (at: number) => 1 + (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16));
				return { mime, width: three(24), height: three(27) };
			}
			if (tag(12) === 'VP8L') {
				const bits = v.getUint32(21, true);
				return { mime, width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
			}
			return {
				mime,
				width: v.getUint16(26, true) & 0x3fff,
				height: v.getUint16(28, true) & 0x3fff
			};
		}
		if (v.getUint16(0) !== 0xffd8) return null;
		for (let at = 2; ;) {
			if (b[at] !== 0xff) return null;
			const mark = b[at + 1];
			if (mark === 0xff) at++;
			// The frame's size, in whichever way it is packed.
			else if (mark >= 0xc0 && mark <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(mark))
				return { mime: 'image/jpeg', width: v.getUint16(at + 7), height: v.getUint16(at + 5) };
			else at += 2 + v.getUint16(at + 2);
		}
	} catch {
		// It ends before it says.
		return null;
	}
}

const escape = (s: string) =>
	s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** A zip of parts as they are. Their checksums are left out: only docx-preview reads it, and it looks at none. */
function stored(parts: Map<string, Uint8Array>): Uint8Array {
	const names = [...parts.keys()].map((n) => new TextEncoder().encode(n));
	const size = [...parts.values()].reduce((n, b, i) => n + b.length + 76 + 2 * names[i].length, 22);
	const out = new Uint8Array(size);
	const v = new DataView(out.buffer);
	const offsets: number[] = [];
	let at = 0;
	[...parts.values()].forEach((b, i) => {
		offsets.push(at);
		v.setUint32(at, 0x04034b50, true);
		v.setUint16(at + 4, 20, true);
		v.setUint32(at + 18, b.length, true);
		v.setUint32(at + 22, b.length, true);
		v.setUint16(at + 26, names[i].length, true);
		out.set(names[i], at + 30);
		out.set(b, at + 30 + names[i].length);
		at += 30 + names[i].length + b.length;
	});
	const directory = at;
	[...parts.values()].forEach((b, i) => {
		v.setUint32(at, 0x02014b50, true);
		v.setUint16(at + 4, 20, true);
		v.setUint16(at + 6, 20, true);
		v.setUint32(at + 20, b.length, true);
		v.setUint32(at + 24, b.length, true);
		v.setUint16(at + 28, names[i].length, true);
		v.setUint32(at + 42, offsets[i], true);
		out.set(names[i], at + 46);
		at += 46 + names[i].length;
	});
	v.setUint32(at, 0x06054b50, true);
	v.setUint16(at + 8, parts.size, true);
	v.setUint16(at + 10, parts.size, true);
	v.setUint32(at + 12, at - directory, true);
	v.setUint32(at + 16, directory, true);
	return out;
}
