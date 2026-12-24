// The parts of a Word or Excel file, read as text without a DOM, so that it works in a
// worker. A document type is refused, and with it every entity but XML's own five, so
// that nothing in a file can make itself larger as it is read, or name another place.
import { OfficeError } from './office';

export interface Visitor {
	open?(name: string, attrs: Record<string, string>, empty: boolean, prefix: string): void;
	close?(name: string): void;
	text?(s: string): void;
}

/**
 * Calls the visitor for each element opened and closed, and the text
 * between, in order. Names lose their namespace prefix (x:c is c), which comes last, and
 * attributes keep theirs (r:id). Comments and the like end just where a browser's reader
 * ends them, so that none can hide elements from what counts them here.
 */
export function walk(xml: string, v: Visitor) {
	let i = 0;
	const n = xml.length;
	while (i < n) {
		const lt = xml.indexOf('<', i);
		const stop = lt < 0 ? n : lt;
		if (stop > i) v.text?.(unescape(xml.slice(i, stop)));
		if (lt < 0) return;
		if (xml.startsWith('<![CDATA[', lt)) {
			const e = xml.indexOf(']]>', lt + 9);
			if (e < 0) throw new OfficeError('unreadable');
			v.text?.(xml.slice(lt + 9, e));
			i = e + 3;
			continue;
		}
		if (xml.startsWith('<!--', lt)) {
			const e = xml.indexOf('-->', lt + 4);
			if (e < 0) throw new OfficeError('unreadable');
			i = e + 3;
			continue;
		}
		// A document type, or something that is no XML.
		if (xml[lt + 1] === '!') throw new OfficeError('unreadable');
		if (xml[lt + 1] === '?') {
			const e = xml.indexOf('?>', lt + 2);
			if (e < 0) throw new OfficeError('unreadable');
			i = e + 2;
			continue;
		}
		// The tag's end: the first > outside a quoted value.
		let gt = lt + 1;
		let quote = '';
		for (; gt < n; gt++) {
			const c = xml[gt];
			if (quote) {
				if (c === quote) quote = '';
			} else if (c === '"' || c === "'") quote = c;
			else if (c === '>') break;
		}
		if (gt >= n) throw new OfficeError('unreadable');
		const body = xml.slice(lt + 1, gt);
		i = gt + 1;
		if (body.startsWith('/')) {
			v.close?.(local(body.slice(1).trim()));
			continue;
		}
		const empty = body.endsWith('/');
		const tag = empty ? body.slice(0, -1) : body;
		const whole = tag.match(/^[^\s/>]+/)?.[0] ?? '';
		const name = local(whole);
		v.open?.(name, attributes(tag), empty, whole.slice(0, Math.max(0, whole.indexOf(':'))));
		if (empty) v.close?.(name);
	}
}

const local = (name: string) => name.slice(name.indexOf(':') + 1);

const space = (c: string) => c === ' ' || c === '\t' || c === '\n' || c === '\r';

/**
 * A tag's attributes, read in one pass. A regular expression for them took
 * the square of the tag's length on a long run of letters with no =, which
 * a file of a few hundred bytes could hold.
 */
export function attributes(tag: string): Record<string, string> {
	const attrs: Record<string, string> = {};
	const n = tag.length;
	let i = 0;
	while (i < n && !space(tag[i])) i++; // the tag's name
	while (i < n) {
		while (i < n && space(tag[i])) i++;
		const from = i;
		while (i < n && !space(tag[i]) && tag[i] !== '=') i++;
		const key = tag.slice(from, i);
		while (i < n && space(tag[i])) i++;
		if (tag[i] !== '=') {
			if (i === from) i++; // nothing read: step past it
			continue;
		}
		i++;
		while (i < n && space(tag[i])) i++;
		const quote = tag[i];
		if (quote !== '"' && quote !== "'") continue;
		const end = tag.indexOf(quote, i + 1);
		if (end < 0) break;
		if (key) attrs[key] = unescape(tag.slice(i + 1, end));
		i = end + 1;
	}
	return attrs;
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

function unescape(s: string): string {
	if (!s.includes('&')) return s;
	return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/g, (whole, ref: string) => {
		if (ref[0] !== '#') return ENTITIES[ref] ?? whole;
		const code = ref[1] === 'x' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
		return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
	});
}

// Control characters other than tabs and line ends.
// eslint-disable-next-line no-control-regex
const CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/**
 * Text as a person wrote it: Excel's escapes for characters XML cannot hold
 * (_x000D_) undone, line ends made \n, and other control characters taken
 * out.
 */
export function clean(s: string): string {
	return s
		.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
		.replace(/\r\n?/g, '\n')
		.replace(CONTROLS, '');
}

/** What a part refers to: another part, or with `external` an address elsewhere. */
export interface Relation {
	type: string;
	target: string;
	external: boolean;
}

/**
 * A part's relations by their IDs, with the parts they name from the folder it is in. Those
 * to anything outside the file are left out, unless they are asked for.
 */
export function relations(xml: string, base: string, outside = false): Map<string, Relation> {
	const out = new Map<string, Relation>();
	walk(xml, {
		open(name, a) {
			if (name !== 'Relationship' || !a.Id || !a.Target) return;
			const external = a.TargetMode === 'External';
			if (external && !outside) return;
			const target = external ? a.Target : resolvePath(base, a.Target);
			out.set(a.Id, { type: a.Type ?? '', target, external });
		}
	});
	return out;
}

function resolvePath(base: string, target: string): string {
	const parts = (target.startsWith('/') ? target.slice(1) : base + target).split('/');
	const out: string[] = [];
	for (const p of parts) {
		if (p === '..') out.pop();
		else if (p && p !== '.') out.push(p);
	}
	return out.join('/');
}
