// HTML as blocks the editor can hold: a saved web page, a note from another app. No DOM, so
// it runs in a worker, and nothing in it is ever run, fetched or drawn: tags are read as what
// they mean, and all else in them is left behind.
import type { JSONContent } from '@tiptap/core';
import { cleanText } from './common';
import {
	br,
	callout,
	codeBlock,
	flowToBlocks,
	fold,
	heading,
	isInline,
	itemContent,
	linkMark,
	orEmpty,
	paragraph,
	plain,
	rule,
	script,
	table,
	text,
	tidy,
	withMark,
	type Cell,
	type Mark
} from './nodes';

interface Element {
	tag: string;
	attrs: Record<string, string>;
	children: (Element | string)[];
}

/** The most tags one text may have, and how deep they may go; deeper ones are taken apart. */
const MAX_TAGS = 2_000_000;
const MAX_DEEP = 100;

const VOID = new Set(
	'area base br col embed hr img input link meta param source track wbr en-media en-todo'.split(' ')
);
/** What is left out with all that is in it. */
const HIDDEN = new Set(
	'script style template noscript head title svg math canvas object embed applet select textarea button datalist map frameset'.split(
		' '
	)
);
/** Those whose insides are no HTML: they end at their own end tag alone. */
const RAW = new Set(['script', 'style', 'textarea', 'title', 'noscript', 'template', 'iframe']);
const BLOCKS = new Set(
	`address article aside blockquote body caption center dd details dialog dir div dl dt fieldset
	figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr html legend li main menu nav ol
	p pre section summary table tbody td tfoot th thead tr ul`.split(/\s+/)
);
/** What each of these ends by beginning, up to the element that holds them. */
const ENDS: Record<string, [ended: string[], within: string[]]> = {
	li: [['li'], ['ul', 'ol', 'menu', 'dir']],
	dt: [['dt', 'dd'], ['dl']],
	dd: [['dt', 'dd'], ['dl']],
	tr: [['tr', 'td', 'th', 'caption', 'colgroup'], ['table']],
	td: [
		['td', 'th'],
		['tr', 'table']
	],
	th: [
		['td', 'th'],
		['tr', 'table']
	],
	tbody: [['thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'colgroup'], ['table']],
	thead: [['caption', 'colgroup'], ['table']],
	tfoot: [['thead', 'tbody', 'tr', 'td', 'th'], ['table']]
};

const ENTITIES: Record<string, string> = Object.fromEntries(
	(
		'amp & lt < gt > quot " apos \' nbsp \u00a0 iexcl ¡ cent ¢ pound £ yen ¥ sect § uml ¨ copy © ordf ª laquo « not ¬ shy \u00ad reg ® macr ¯ deg ° plusmn ± sup2 ² sup3 ³ acute ´ micro µ para ¶ middot · cedil ¸ sup1 ¹ ordm º raquo » frac14 ¼ frac12 ½ frac34 ¾ iquest ¿ ' +
		'Agrave À Aacute Á Acirc Â Atilde Ã Auml Ä Aring Å AElig Æ Ccedil Ç Egrave È Eacute É Ecirc Ê Euml Ë Igrave Ì Iacute Í Icirc Î Iuml Ï ETH Ð Ntilde Ñ Ograve Ò Oacute Ó Ocirc Ô Otilde Õ Ouml Ö times × Oslash Ø Ugrave Ù Uacute Ú Ucirc Û Uuml Ü Yacute Ý THORN Þ szlig ß ' +
		'agrave à aacute á acirc â atilde ã auml ä aring å aelig æ ccedil ç egrave è eacute é ecirc ê euml ë igrave ì iacute í icirc î iuml ï eth ð ntilde ñ ograve ò oacute ó ocirc ô otilde õ ouml ö divide ÷ oslash ø ugrave ù uacute ú ucirc û uuml ü yacute ý thorn þ yuml ÿ ' +
		'OElig Œ oelig œ Scaron Š scaron š Yuml Ÿ fnof ƒ circ ˆ tilde ˜ ensp \u2002 emsp \u2003 thinsp \u2009 zwnj \u200c zwj \u200d lrm \u200e rlm \u200f ndash – mdash — lsquo ‘ rsquo ’ sbquo ‚ ldquo “ rdquo ” bdquo „ dagger † Dagger ‡ bull • hellip … permil ‰ prime ′ Prime ″ lsaquo ‹ rsaquo › euro € trade ™ larr ← uarr ↑ rarr → darr ↓ harr ↔ rArr ⇒ hArr ⇔ minus − lowast ∗ radic √ infin ∞ asymp ≈ ne ≠ equiv ≡ le ≤ ge ≥ sum ∑ prod ∏ part ∂ int ∫ ' +
		'alpha α beta β gamma γ delta δ epsilon ε theta θ lambda λ mu μ pi π rho ρ sigma σ tau τ phi φ chi χ psi ψ omega ω Gamma Γ Delta Δ Theta Θ Lambda Λ Pi Π Sigma Σ Phi Φ Psi Ψ Omega Ω check ✓ hearts ♥ star ☆'
	)
		.split(' ')
		.reduce<[string, string][]>((all, s, i, list) => (i % 2 ? [...all, [list[i - 1], s]] : all), [])
);

export function unescapeHtml(s: string): string {
	if (!s.includes('&')) return s;
	return s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(\w{2,8}));/gi, (all, dec, hex, name) => {
		if (name) return Object.hasOwn(ENTITIES, name) ? ENTITIES[name] : all;
		const code = dec ? Number(dec) : parseInt(hex, 16);
		return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
	});
}

const NAME = /[a-z][a-z0-9:-]*/iy;
const ATTRIBUTE = /[\s/]*([^\s/>=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/y;

/** HTML as a tree, whatever is wrong with it. */
export function parseHtml(source: string): Element {
	const root: Element = { tag: '', attrs: {}, children: [] };
	const stack = [root];
	const say = (s: string) => {
		if (s) stack.at(-1)!.children.push(unescapeHtml(s));
	};
	const closeTo = (tags: string[], within: string[]) => {
		for (let i = stack.length - 1; i > 0; i--) {
			if (within.includes(stack[i].tag)) return;
			if (!tags.includes(stack[i].tag)) continue;
			stack.length = i;
			return closeTo(tags, within);
		}
	};
	let count = 0;
	let i = 0;
	while (i < source.length) {
		const lt = source.indexOf('<', i);
		if (lt < 0 || count > MAX_TAGS) {
			say(source.slice(i));
			break;
		}
		say(source.slice(i, lt));
		if (source.startsWith('<!--', lt)) {
			const end = source.indexOf('-->', lt + 4);
			i = end < 0 ? source.length : end + 3;
			continue;
		}
		if (source[lt + 1] === '!' || source[lt + 1] === '?') {
			const end = source.indexOf('>', lt);
			i = end < 0 ? source.length : end + 1;
			continue;
		}
		const isEnd = source[lt + 1] === '/';
		NAME.lastIndex = lt + (isEnd ? 2 : 1);
		const name = NAME.exec(source)?.[0];
		if (!name) {
			say('<');
			i = lt + 1;
			continue;
		}
		const tag = name.toLowerCase();
		i = NAME.lastIndex;
		const attrs: Record<string, string> = {};
		for (;;) {
			ATTRIBUTE.lastIndex = i;
			const m = ATTRIBUTE.exec(source);
			if (!m) break;
			i = ATTRIBUTE.lastIndex;
			const key = m[1].toLowerCase();
			if (!Object.hasOwn(attrs, key) && key !== '__proto__')
				attrs[key] = unescapeHtml(m[2] ?? m[3] ?? m[4] ?? '');
		}
		const gt = source.indexOf('>', i);
		const isEmpty = source[gt - 1] === '/';
		i = gt < 0 ? source.length : gt + 1;
		count++;
		if (isEnd) {
			const at = stack.findLastIndex((e) => e.tag === tag);
			// A stray end of something around a cell or an item closes nothing in it.
			const wall = stack.findLastIndex((e) => e.tag === 'td' || e.tag === 'th' || e.tag === 'li');
			if (at > 0 && (at >= wall || BLOCKS.has(tag))) stack.length = at;
			continue;
		}
		const ends = ENDS[tag];
		if (ends) closeTo(...ends);
		if (BLOCKS.has(tag)) closeTo(['p'], ['td', 'th', 'li', 'div', 'blockquote', 'table']);
		const element: Element = { tag, attrs, children: [] };
		stack.at(-1)!.children.push(element);
		if (VOID.has(tag)) continue;
		if (RAW.has(tag)) {
			const end = endOf(source, tag, i);
			element.children.push(source.slice(i, end));
			const after = source.indexOf('>', end);
			i = after < 0 ? source.length : after + 1;
			continue;
		}
		if (!(isEmpty && !BLOCKS.has(tag)) && stack.length < MAX_DEEP) stack.push(element);
	}
	return root;
}

/** Where the end tag of an element whose insides are no HTML begins. */
function endOf(source: string, tag: string, from: number): number {
	const end = new RegExp(`</${tag}(?=[\\s/>])`, 'gi');
	end.lastIndex = from;
	return end.exec(source)?.index ?? source.length;
}

const words = (e: Element): string =>
	e.children
		.map((c) =>
			typeof c === 'string' ? c : c.tag === 'br' ? '\n' : HIDDEN.has(c.tag) ? '' : words(c)
		)
		.join('');
const elements = (e: Element, tag?: string) =>
	e.children.filter((c): c is Element => typeof c !== 'string' && (!tag || c.tag === tag));

/** A box to check that stands in a line, until the lines are put together as a list. */
const BOX = 'box';
const isBoxed = (n: JSONContent) => n.type === 'paragraph' && n.content?.[0]?.type === BOX;

const HEADING = /^h([1-6])$/;
const MARKS: Record<string, string> = {
	b: 'bold',
	strong: 'bold',
	i: 'italic',
	em: 'italic',
	cite: 'italic',
	dfn: 'italic',
	var: 'italic',
	u: 'underline',
	ins: 'underline',
	s: 'strike',
	del: 'strike',
	strike: 'strike',
	code: 'code',
	kbd: 'code',
	samp: 'code',
	tt: 'code'
};
const HIGHLIGHTS = ['yellow', 'green', 'blue', 'pink', 'red', 'orange', 'purple', 'gray'];

/** What a style says of how words look. */
function styled(style: string): Mark[] {
	const out: Mark[] = [];
	const says = (property: string, value: string) =>
		new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*(?:${value})`, 'i').test(style);
	if (says('font-weight', 'bold|[6-9]00')) out.push({ type: 'bold' });
	if (says('font-style', 'italic|oblique')) out.push({ type: 'italic' });
	if (says('text-decoration(?:-line)?', '[^;]*underline')) out.push({ type: 'underline' });
	if (says('text-decoration(?:-line)?', '[^;]*line-through')) out.push({ type: 'strike' });
	const marked = /-(?:en|evernote)-highlight\s*:\s*(\w+)/i.exec(style)?.[1].toLowerCase();
	if (marked)
		out.push({
			type: 'highlight',
			attrs: { color: HIGHLIGHTS.includes(marked) ? marked : 'yellow' }
		});
	return out;
}

class Reader {
	hidden = 0;

	/** What an element holds, words and blocks in one run. */
	flow(e: Element, isTyped = false): JSONContent[] {
		const out: JSONContent[] = [];
		// Spaces that stand together are one, and those after a block or a line's end are none, also
		// where a tag begins between them. One that an element begins with stays: what is before the
		// element is known only to who holds it, and lines lose the spaces at their ends.
		const add = (n: JSONContent) => {
			const last = out.at(-1);
			const isAfterSpace =
				last && (!isInline(last) || last.type === 'hardBreak' || / $/.test(last.text ?? ''));
			const isCode = n.marks?.some((m) => m.type === 'code');
			if (n.type !== 'text' || isCode || !isAfterSpace) return void out.push(n);
			const kept = n.text!.replace(/^ /, '');
			if (kept) out.push({ ...n, text: kept });
		};
		for (const c of e.children) {
			if (typeof c !== 'string') {
				for (const n of this.element(c, isTyped))
					if (isTyped) out.push(n);
					else add(n);
				continue;
			}
			const s = cleanText(c);
			if (isTyped)
				s.split('\n').forEach((line, i) => {
					if (i) out.push(br());
					if (line) out.push(text(line));
				});
			else if (s) add(text(s.replace(/[ \t\r\n\f]+/g, ' ').replace(/\u00a0/g, ' ')));
		}
		return out;
	}

	blocks(e: Element): JSONContent[] {
		return this.lines(this.flow(e));
	}

	/** Words and blocks as blocks alone, with lines that begin with a box as a list of tasks. */
	lines(flow: JSONContent[]): JSONContent[] {
		const parts: JSONContent[] = [];
		let line: JSONContent[] = [];
		const flush = () => {
			const [first] = line;
			if (first?.type === BOX)
				parts.push({ type: 'paragraph', content: [first, ...trimmed(line.slice(1))] });
			else for (const b of flowToBlocks(line)) parts.push(b);
			line = [];
		};
		for (const n of flow) {
			if (n.type === BOX) flush();
			if (n.type === BOX || isInline(n)) line.push(n);
			else {
				flush();
				parts.push(n);
			}
		}
		flush();
		const out: JSONContent[] = [];
		for (const n of parts) {
			if (!isBoxed(n)) {
				// Each box in a line of its own element is a list of one, until they meet here.
				const last = out.at(-1);
				if (n.type === 'taskList' && last?.type === 'taskList') last.content!.push(...n.content!);
				else out.push(n);
				continue;
			}
			const [box, ...rest] = n.content!;
			const item = {
				type: 'taskItem',
				attrs: { checked: box.attrs!.checked },
				content: [paragraph(rest)]
			};
			const last = out.at(-1);
			if (last?.type === 'taskList') last.content!.push(item);
			else out.push({ type: 'taskList', content: [item] });
		}
		return out;
	}

	/** An element that is words when all in it is, and blocks when not, with a mark on them. */
	marked(e: Element, marks: Mark[], isTyped: boolean): JSONContent[] {
		let inner = this.flow(e, isTyped);
		for (const m of marks) inner = withMark(inner, m);
		return inner;
	}

	element(e: Element, isTyped: boolean): JSONContent[] {
		const { tag, attrs } = e;
		const style = attrs.style ?? '';
		if (HIDDEN.has(tag)) {
			if (tag === 'script' || tag === 'style' || tag === 'object') this.hidden++;
			return [];
		}
		if (attrs.hidden !== undefined || /display\s*:\s*none/i.test(style)) return [];
		const level = HEADING.exec(tag);
		if (level) {
			const inner = this.flow(e);
			const line = inner.filter(isInline);
			const rest = inner.filter((n) => !isInline(n));
			const said = trimmed(line).map((n) =>
				n.marks ? { ...n, marks: n.marks.filter((m) => m.type !== 'bold') } : n
			);
			return [...(said.length ? [heading(Number(level[1]), tidy(said))] : []), ...rest];
		}
		if (MARKS[tag]) return this.marked(e, [{ type: MARKS[tag] }, ...styled(style)], isTyped);
		switch (tag) {
			case 'br':
				return [br()];
			case 'hr':
				return [rule()];
			case 'mark':
				return this.marked(e, [{ type: 'highlight', attrs: { color: 'yellow' } }], isTyped);
			case 'a':
				return attrs.href && !attrs.href.startsWith('#')
					? this.marked(e, [linkMark(attrs.href.trim())], isTyped)
					: this.flow(e, isTyped);
			case 'sub':
			case 'sup': {
				const inner = this.flow(e, isTyped);
				return inner.every(isInline) ? script(inner, tag === 'sup') : inner;
			}
			case 'img':
				return attrs.src ? [image(attrs)] : [];
			case 'iframe':
			case 'video':
			case 'audio': {
				const src = attrs.src ?? elements(e, 'source')[0]?.attrs.src;
				const name = attrs.title || src?.replace(/[?#].*$/, '').replace(/^.*\//, '') || src;
				return src ? [paragraph([text(cleanText(name!), [linkMark(src)])])] : [];
			}
			case 'input':
				return attrs.type?.toLowerCase() === 'checkbox'
					? [{ type: BOX, attrs: { checked: attrs.checked !== undefined } }]
					: [];
			case 'en-todo':
				return [{ type: BOX, attrs: { checked: attrs.checked === 'true' } }];
			case 'ul':
			case 'ol':
			case 'menu':
			case 'dir':
				return this.list(e);
			case 'li':
				return this.blocks(e);
			case 'dt':
				return this.lines(withMark(this.flow(e), { type: 'bold' }));
			case 'pre': {
				const inside = elements(e, 'code')[0];
				const language = /(?:^|\s)(?:language|lang)-([\w+#-]{1,30})/.exec(
					`${attrs.class ?? ''} ${inside?.attrs.class ?? ''}`
				);
				return [codeBlock(cleanText(words(e)).replace(/^\n|\n$/g, ''), language?.[1] ?? null)];
			}
			case 'blockquote':
				return [{ type: 'blockquote', content: orEmpty(this.blocks(e)) }];
			case 'aside':
				return [callout('note', this.blocks(e))];
			case 'details': {
				const summary = elements(e, 'summary')[0];
				const rest = { ...e, children: e.children.filter((c) => c !== summary) };
				return [fold(summary ? words(summary) : '', this.blocks(rest), attrs.open !== undefined)];
			}
			case 'figure': {
				const caption = elements(e, 'figcaption')[0];
				const inner = this.blocks({ ...e, children: e.children.filter((c) => c !== caption) });
				const said = caption ? cleanText(words(caption)).replace(/\s+/g, ' ').trim() : '';
				if (!said) return inner;
				const only = inner.length === 1 && inner[0].content?.length === 1 && inner[0].content[0];
				if (only && only.type === 'image') {
					only.attrs = { ...only.attrs, caption: said.replace(/["<>]/g, "'").slice(0, 500) };
					return inner;
				}
				return [...inner, paragraph([text(said)])];
			}
			case 'table':
				return this.table(e);
		}
		if (/-en-codeblock\s*:\s*true/i.test(style))
			return [codeBlock(this.blocks(e).map(plain).join('\n'))];
		if (BLOCKS.has(tag)) return this.lines(this.flow(e, isTyped));
		return this.marked(e, styled(style), isTyped);
	}

	list(e: Element): JSONContent[] {
		const style = e.attrs.style ?? '';
		const isTasks =
			/-en-todo\s*:\s*true/i.test(style) || /\btasks?\b|task-list/.test(e.attrs.class ?? '');
		const items: { blocks: JSONContent[]; checked: boolean | null }[] = [];
		for (const c of e.children) {
			if (typeof c === 'string') {
				if (c.trim())
					items.push({ blocks: [paragraph([text(cleanText(c).trim())])], checked: null });
				continue;
			}
			// A list right in a list, as some programs write one under an item.
			if (c.tag === 'ul' || c.tag === 'ol') {
				const last = items.at(-1);
				if (last) last.blocks.push(...this.list(c));
				else items.push({ blocks: this.list(c), checked: null });
				continue;
			}
			const flow = this.flow(c);
			const first = flow.findIndex((n) => n.type === BOX);
			const isBox =
				first === 0 || (first > 0 && flow.slice(0, first).every((n) => !plain(n).trim()));
			const checked = isBox
				? flow[first].attrs!.checked
				: isTasks
					? /-en-checked\s*:\s*true/i.test(c.attrs.style ?? '')
					: null;
			items.push({ blocks: this.lines(isBox ? flow.slice(first + 1) : flow), checked });
		}
		const out: JSONContent[] = [];
		const start = Math.round(Number(e.attrs.start));
		for (const { blocks, checked } of items) {
			const type = checked !== null ? 'taskList' : e.tag === 'ol' ? 'orderedList' : 'bulletList';
			const item =
				checked !== null
					? { type: 'taskItem', attrs: { checked }, content: itemContent(blocks) }
					: { type: 'listItem', content: itemContent(blocks) };
			const last = out.at(-1);
			if (last?.type === type) last.content!.push(item);
			else
				out.push({
					type,
					...(type === 'orderedList'
						? { attrs: { start: start >= 0 ? start : 1, type: null } }
						: {}),
					content: [item]
				});
		}
		return out;
	}

	table(e: Element): JSONContent[] {
		const rows: Element[] = [];
		const heads = new Set<Element>();
		const caption: JSONContent[] = [];
		const find = (at: Element, isHead: boolean) => {
			for (const c of elements(at)) {
				if (c.tag === 'tr') {
					rows.push(c);
					if (isHead) heads.add(c);
				} else if (c.tag === 'caption') caption.push(...this.blocks(c));
				else if (c.tag !== 'table') find(c, isHead || c.tag === 'thead');
			}
		};
		find(e, false);
		/** For each column, how many rows the cell above still goes on. */
		const held: { rows: number; span: number }[] = [];
		const cells = rows.map((tr) => {
			const out: Cell[] = [];
			let c = 0;
			const above = () => {
				while (held[c]?.rows > 0) {
					const { span } = held[c];
					for (let i = c; i < c + span; i++) held[i].rows--;
					out.push({ header: false, joined: true, colspan: span, blocks: [] });
					c += span;
				}
			};
			for (const td of elements(tr)) {
				if (td.tag !== 'td' && td.tag !== 'th') continue;
				above();
				const span = Math.min(100, Math.max(1, Math.round(Number(td.attrs.colspan)) || 1));
				const down = Math.min(1000, Math.max(1, Math.round(Number(td.attrs.rowspan)) || 1));
				for (let i = c; i < c + span; i++) held[i] = { rows: down - 1, span };
				const align = /(?:^|;)\s*text-align\s*:\s*(center|right)/i.exec(td.attrs.style ?? '')?.[1];
				out.push({
					header: td.tag === 'th' || heads.has(tr),
					colspan: span,
					align: ((align ?? td.attrs.align)?.toLowerCase().match(/^(?:center|right)$/)?.[0] ??
						null) as Cell['align'],
					// A table in a cell is its lines.
					blocks: this.blocks(td).flatMap((b) => (b.type === 'table' ? linesOf(b) : [b]))
				});
				c += span;
			}
			above();
			return out;
		});
		const full = cells.filter((r) => r.length);
		// One cell is only a way to set a text in.
		if (full.length === 1 && full[0].length === 1) return [...caption, ...full[0][0].blocks];
		const made = full.length ? table(full) : null;
		return [...caption, ...(made ? [made] : full.flatMap((r) => r.flatMap((c) => c.blocks)))];
	}
}

const linesOf = (n: JSONContent): JSONContent[] =>
	(n.content ?? []).map((row) =>
		paragraph([text((row.content ?? []).map((c) => plain(c).trim()).join(' | ') || ' ')])
	);

function trimmed(line: JSONContent[]): JSONContent[] {
	return flowToBlocks(line).flatMap((b, i) => [...(i ? [br()] : []), ...(b.content ?? [])]);
}

function image(attrs: Record<string, string>): JSONContent {
	return {
		type: 'image',
		attrs: {
			src: attrs.src.trim(),
			alt: cleanText(attrs.alt ?? '').trim() || null,
			title: null,
			size: null,
			side: null,
			caption: null
		}
	};
}

export interface HtmlRead {
	title: string;
	blocks: JSONContent[];
	/** How many scripts and styles were left out. */
	hidden: number;
}

/** Reads a page or a piece of one. */
export function readHtml(source: string): HtmlRead {
	const root = parseHtml(source);
	let title = '';
	const find = (e: Element, deep: number) => {
		for (const c of elements(e)) {
			if (c.tag === 'title') title ||= unescapeHtml(words(c)).replace(/\s+/g, ' ').trim();
			else if (deep < 3 && /^(?:html|head)$/.test(c.tag)) find(c, deep + 1);
		}
	};
	find(root, 0);
	const reader = new Reader();
	const blocks = reader.blocks(root);
	return { title: cleanText(title), blocks, hidden: reader.hidden };
}
