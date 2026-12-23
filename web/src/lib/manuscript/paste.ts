// Clean paste: text from Word, Google Docs or a web page comes in with its
// paragraphs, headings, lists, links, bold and italics, and without its fonts,
// colors, spacing and hidden parts. What is left goes through the editor's
// schema, which is what keeps out anything the book cannot hold.
import { Fragment, Slice, type Node as PNode, type Schema } from '@tiptap/pm/model';

const DROP =
	'script,style,meta,link,title,base,template,noscript,iframe,object,embed,svg,math,form,input,button,select,textarea,audio,video,canvas,xml,head,[hidden],[aria-hidden="true"]';
/** What stays of each element's attributes. */
const KEEP: Record<string, string[]> = {
	a: ['href', 'title'],
	img: ['src', 'alt', 'title'],
	ol: ['start'],
	td: ['colspan', 'rowspan'],
	th: ['colspan', 'rowspan']
};
const BLOCKS =
	'address,article,aside,blockquote,dd,div,dl,dt,figure,figcaption,footer,h1,h2,h3,h4,h5,h6,header,hr,li,main,nav,ol,p,pre,section,table,ul';
const HEADINGS = 'h1,h2,h3,h4,h5,h6';

const unwrap = (el: Element) => el.replaceWith(...el.childNodes);

/** Wraps what an element holds in another. */
function wrapInside(el: Element, tag: string) {
	const inner = el.ownerDocument.createElement(tag);
	inner.append(...el.childNodes);
	el.append(inner);
}

/** Says with tags what the styles of a span say: bold, italic, underline, strikethrough. */
function readStyles(el: HTMLElement) {
	const s = el.style;
	const tag = el.localName;
	const weight = s.fontWeight;
	const bold = /^(bold|bolder)$/.test(weight) || Number(weight) >= 600;
	const plain = /^(normal|lighter)$/.test(weight) || (weight !== '' && Number(weight) < 600);
	const italic = /^(italic|oblique)/.test(s.fontStyle);
	const line = `${s.textDecoration} ${s.textDecorationLine}`;
	if (bold && !/^(b|strong|h[1-6]|th)$/.test(tag)) wrapInside(el, 'strong');
	if (italic && !/^(i|em)$/.test(tag)) wrapInside(el, 'em');
	if (/underline/.test(line) && tag !== 'u' && tag !== 'a') wrapInside(el, 'u');
	if (/line-through/.test(line) && !/^(s|del|strike)$/.test(tag)) wrapInside(el, 's');
	// Google Docs puts a whole copy in a <b> that says it is not bold.
	if (/^(b|strong)$/.test(tag) && plain) unwrap(el);
	else if (/^(i|em)$/.test(tag) && s.fontStyle === 'normal') unwrap(el);
}

/** Word writes a list as paragraphs, each with its level in a style and its mark in the text. */
function readWordLists(body: HTMLElement) {
	const items = [...body.querySelectorAll<HTMLElement>('p,h1,h2,h3,h4,h5,h6')];
	let lists: { level: number; list: HTMLElement }[] = [];
	let last: Element | null = null;
	for (const p of items) {
		const style = p.getAttribute('style') ?? '';
		const level = Number(/mso-list:[^;]*?level(\d+)/i.exec(style)?.[1] ?? 0);
		if (!level || p.closest('li,table')) {
			lists = [];
			last = null;
			continue;
		}
		const mark = [...p.querySelectorAll<HTMLElement>('span')].find((s) =>
			/mso-list:\s*ignore/i.test(s.getAttribute('style') ?? '')
		);
		const ordered = /^\s*\(?([0-9]+|[a-z]{1,4})[.)]/i.test(mark?.textContent ?? '');
		mark?.remove();
		// Something else between two items ends the list.
		if (last && last.nextElementSibling !== p) lists = [];
		while (lists.length && lists[lists.length - 1].level > level) lists.pop();
		let top = lists[lists.length - 1];
		if (!top || top.level < level) {
			const list = body.ownerDocument.createElement(ordered ? 'ol' : 'ul');
			const under = top?.list.lastElementChild;
			if (under) under.append(list);
			else p.before(list);
			top = { level, list };
			lists.push(top);
		}
		const li = body.ownerDocument.createElement('li');
		const line = body.ownerDocument.createElement('p');
		line.append(...p.childNodes);
		li.append(line);
		top.list.append(li);
		last = lists[0].list;
		p.remove();
	}
}

/** A div of words alone is a paragraph. */
function readDivs(body: HTMLElement) {
	for (const div of [...body.querySelectorAll('div,section,article,main,header,footer,center')])
		if (!div.querySelector(BLOCKS) && !div.closest('p,pre')) {
			const p = div.ownerDocument.createElement('p');
			p.append(...div.childNodes);
			div.replaceWith(p);
		} else unwrap(div);
}

const isBlank = (el: Element) =>
	!el.querySelector('img,hr') && !(el.textContent ?? '').replace(/[\s\u00a0\u200b\ufeff]/g, '');

export interface PasteOptions {
	/** Whether an image may stay, by its address. */
	keepImage: (src: string) => boolean;
}

/** Pasted HTML with only what the book keeps. */
export function cleanHTML(html: string, options: PasteOptions): string {
	const doc = new DOMParser().parseFromString(html, 'text/html');
	const body = doc.body;
	const own = !!body.querySelector('[data-pm-slice]');

	const comments = doc.createTreeWalker(body, NodeFilter.SHOW_COMMENT);
	const gone: ChildNode[] = [];
	while (comments.nextNode()) gone.push(comments.currentNode as Comment);
	for (const c of gone) c.remove();
	for (const el of body.querySelectorAll(DROP)) el.remove();
	for (const img of [...body.querySelectorAll('img')])
		if (!options.keepImage(img.getAttribute('src') ?? '')) img.remove();
	// Copied from this editor (or another built like it): the shape is already right.
	if (own) return body.innerHTML;

	for (const el of [...body.querySelectorAll<HTMLElement>('*')]) {
		const style = (el.getAttribute('style') ?? '').toLowerCase();
		if (/display:\s*none|visibility:\s*hidden|mso-hide:\s*all/.test(style)) el.remove();
		// Word's own tags (o:p, w:sdt, st1:place) hold words like any other.
		else if (el.localName.includes(':')) unwrap(el);
	}
	readWordLists(body);
	for (const el of [...body.querySelectorAll<HTMLElement>('[style]')]) readStyles(el);
	for (const el of [...body.querySelectorAll('span,font,label,small,big,o\\:p,tt')]) unwrap(el);
	for (const u of [...body.querySelectorAll('a u')]) unwrap(u);
	for (const h of body.querySelectorAll(HEADINGS))
		for (const b of [...h.querySelectorAll('b,strong')]) unwrap(b);
	readDivs(body);

	for (const el of [...body.querySelectorAll('*')]) {
		const keep = KEEP[el.localName] ?? [];
		for (const a of [...el.attributes]) if (!keep.includes(a.name)) el.removeAttribute(a.name);
		// An anchor that marks a place, not a link.
		if (el.localName === 'a' && !/^(https?:|mailto:|tel:)/i.test(el.getAttribute('href') ?? ''))
			unwrap(el);
	}
	body.normalize();

	for (const p of [...body.querySelectorAll('p,h1,h2,h3,h4,h5,h6')]) {
		if (isBlank(p)) {
			// Room between paragraphs is the page's to give.
			if (!p.closest('td,th') && !(p.parentElement?.localName === 'li')) p.remove();
			continue;
		}
		trimStart(p);
	}
	// Google Docs puts a line break between two paragraphs.
	for (const br of [...body.querySelectorAll('br')])
		if (
			br.parentElement === body &&
			(besideBlock(br.previousSibling) || besideBlock(br.nextSibling))
		)
			br.remove();
	const text = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
	while (text.nextNode()) {
		const t = text.currentNode as Text;
		if (!t.parentElement?.closest('pre'))
			t.data = t.data.replace(/[ \n]*\u00a0[ \n\u00a0]*/g, spaces);
	}
	return body.innerHTML;
}

// A lone no-break space may be meant (before a French colon, in "10 km"); a run
// of them, or one beside a space, is spacing.
const spaces = (run: string) => (run === '\u00a0' ? run : ' ');

const besideBlock = (n: Node | null): boolean => {
	while (n && n.nodeType === 3 && !n.textContent!.trim()) n = n.previousSibling;
	return !n || (n.nodeType === 1 && (n as Element).matches(BLOCKS));
};

/** Takes away the tabs and spaces a paragraph was indented with. */
function trimStart(p: Element) {
	const walk = p.ownerDocument.createTreeWalker(p, NodeFilter.SHOW_TEXT);
	while (walk.nextNode()) {
		const t = walk.currentNode as Text;
		t.data = t.data.replace(/^[\s\u00a0]+/, '');
		if (t.data) return;
	}
}

/** A paragraph that is only a mark between scenes: three asterisks, a centered # and the like. */
const BREAK = /^\s*(\*\s*\*\s*\*[\s*]*|⁂|#|~\s*~\s*~[\s~]*|-\s*-\s*-[\s-]*|—\s*—\s*—[\s—]*)\s*$/;

/**
 * What was pasted, ready for a scene: whole scenes give up their contents
 * with a scene break between them, and a line of asterisks is a scene break.
 */
export function intoScene(slice: Slice, schema: Schema): Slice {
	const { section, paragraph, horizontalRule } = schema.nodes;
	let { content, openStart, openEnd } = slice;
	let has = false;
	content.forEach((n) => {
		if (n.type === section) has = true;
	});
	if (has) {
		const blocks: PNode[] = [];
		content.forEach((n, _at, i) => {
			if (n.type !== section) blocks.push(n);
			else {
				if (i) blocks.push(horizontalRule.create());
				n.forEach((b) => blocks.push(b));
			}
		});
		content = Fragment.fromArray(blocks);
		openStart = Math.max(0, openStart - 1);
		openEnd = Math.max(0, openEnd - 1);
	}
	if (content.childCount > 1) {
		const blocks: PNode[] = [];
		let changed = false;
		content.forEach((n, _at, i) => {
			// The ends join the line they are pasted into, so they stay as they are.
			const joins = (i === 0 && openStart > 0) || (i === content.childCount - 1 && openEnd > 0);
			if (n.type === paragraph && !joins && BREAK.test(n.textContent)) {
				blocks.push(horizontalRule.create());
				changed = true;
			} else blocks.push(n);
		});
		if (changed) content = Fragment.fromArray(blocks);
	}
	return content === slice.content ? slice : new Slice(content, openStart, openEnd);
}
