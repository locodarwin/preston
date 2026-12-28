// Rendered Markdown that is copied from a page, as the editor reads it. The editor knows its
// own checklists, code and boxes. Every other app writes them another way: a list's item with
// a box in it, code with its language and a Copy button above, a formula drawn twice.
// It works on a copy that is no page, where nothing runs or loads.
import { safeLanguage } from './diagrams';
import { mathSource } from './mathSource';

const words = (n: Node | null) => (n?.textContent ?? '').replace(/[\s\u200b\ufeff]+/g, ' ').trim();
const isElement = (n: Node | null): n is HTMLElement => n?.nodeType === 1;
const tagOf = (n: Node | null) => (isElement(n) ? n.localName : '');
const isList = (n: Node | null) => /^[uo]l$/.test(tagOf(n));
const make = (tag: string, attrs: Record<string, string> = {}, ...kids: (Node | string)[]) => {
	const el = document.createElement(tag);
	for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
	el.append(...kids);
	return el;
};

/** Takes something out, and what then holds nothing, up to `within`. */
function drop(el: Element, within: Node) {
	let at: Element = el;
	while (at.parentElement && at.parentElement !== within && !holds(at.parentElement, at))
		at = at.parentElement;
	at.remove();
}
const holds = (el: Element, but: Element) =>
	[...el.childNodes].some(
		(n) => n !== but && (words(n) || (isElement(n) && (n.matches('img') || n.querySelector('img'))))
	);

const CHECKBOX = 'input[type="checkbox" i], [role="checkbox"]';
/** The state of a box drawn as a character, or left as it was written. */
const WRITTEN = /^\s*(?:\[([ xX\u00a0])\](?=\s)|([☐☑☒])\ufe0f?)\s*/;

/** Whether an item of a list begins with a box and is ticked, with the box taken out; null for one with none. */
function ticked(li: HTMLElement): boolean | null {
	const isOn = (el: Element) =>
		el.matches('input')
			? el.hasAttribute('checked') || el.getAttribute('aria-checked') === 'true'
			: el.getAttribute('aria-checked') === 'true';
	if (li.matches('[role="checkbox"]')) return isOn(li);
	const box = [...li.querySelectorAll(CHECKBOX)].find((b) => b.closest('li') === li);
	if (box) {
		const before = document.createRange();
		before.setStart(li, 0);
		before.setEndBefore(box);
		if (!words(before.cloneContents())) {
			const on = isOn(box);
			// A box may hold the words it is for.
			if (words(box) && !box.matches('button')) box.replaceWith(...box.childNodes);
			else drop(box, li);
			return on;
		}
	}
	const walk = document.createTreeWalker(li, NodeFilter.SHOW_TEXT);
	let first = walk.nextNode() as Text | null;
	while (first && !words(first)) first = walk.nextNode() as Text | null;
	const m = first?.parentElement?.closest('li') === li && !first.parentElement.closest('code, pre');
	const written = m ? WRITTEN.exec(first!.data) : null;
	if (written) {
		first!.data = first!.data.slice(written[0].length);
		return /[xX☑☒]/.test(written[1] ?? written[2]);
	}
	// A page may keep its boxes out of what is copied. That it is a checklist is still known.
	return li.matches('.task-list-item, [data-task]')
		? li.matches('.is-checked, .checked, [data-task="x" i], [data-checked="true"]')
		: null;
}

/** Lists with boxes as the editor's own checklists. One of both kinds is a list for each run of them. */
function checklists(root: ParentNode) {
	// A list right in a list belongs to the item before it.
	for (const list of root.querySelectorAll<HTMLElement>('ul > ul, ul > ol, ol > ul, ol > ol')) {
		const item = list.previousElementSibling;
		if (tagOf(item) === 'li') item!.append(list);
	}
	// From the last, so that what is in an item is done before it.
	for (const li of [...root.querySelectorAll<HTMLElement>('li')].reverse()) {
		if (li.dataset.type === 'taskItem') continue;
		const on = ticked(li);
		if (on === null) continue;
		// Only bullets have boxes: in a numbered list, one is words, as Markdown reads it.
		if (tagOf(li.parentNode) === 'ol') li.prepend(on ? '[x] ' : '[ ] ');
		else {
			li.dataset.type = 'taskItem';
			li.dataset.checked = String(on);
			li.replaceChildren(make('div', {}, ...li.childNodes));
		}
	}
	for (const list of root.querySelectorAll('ul:not([data-type])')) {
		const items = [...list.children].filter((c) => tagOf(c) === 'li') as HTMLElement[];
		if (!items.some((li) => li.dataset.type)) continue;
		let run: HTMLElement | undefined;
		let kind: string | undefined;
		for (const li of items) {
			if (!run || li.dataset.type !== kind) {
				kind = li.dataset.type;
				run = make('ul', kind ? { 'data-type': 'taskList' } : {});
				list.before(run);
			}
			run.append(li);
		}
		list.remove();
	}
}

/** Code as it shows: a page may have each line in a box of its own, with no line break. */
function codeOf(node: Node): string {
	let out = '';
	const walk = (n: Node) => {
		if (n.nodeType === 3) out += (n as Text).data;
		else if (tagOf(n) === 'br') out += '\n';
		else if (isElement(n) && !n.matches('button, svg, style, script')) {
			const isLine = n !== node && n.matches('div, p, li, tr, [style*="display: block"]');
			if (isLine && out && !out.endsWith('\n')) out += '\n';
			n.childNodes.forEach(walk);
			if (isLine) out += '\n';
		}
	};
	walk(node);
	return out.replace(/\r\n?/g, '\n').replaceAll('\u00a0', ' ').replace(/\n$/, '');
}

const COPY = /^(?:(?:copy|copied)(?: code)?!?)?$/i;
/** The names a page may give a language that code names another way. */
const LONG: Record<string, string> = {
	js: 'javascript',
	ts: 'typescript',
	py: 'python',
	sh: 'shell',
	md: 'markdown',
	yml: 'yaml',
	rb: 'ruby',
	cs: 'c#',
	cpp: 'c++'
};
const isName = (label: string, language: string) => {
	const [a, b] = [label, language].map((s) => LONG[s.toLowerCase()] ?? s.toLowerCase());
	return a === b;
};

/** The language that a block's code, the block, or what is around it alone says it is in. */
function languageOf(code: Element, pre: Element, root: Node): string | null {
	const around = [pre.parentElement, pre.parentElement?.parentElement].filter(
		(el): el is HTMLElement =>
			!!el && root.contains(el) && words(el).length < words(pre).length + 40
	);
	for (const el of [code, pre, ...around]) {
		const named = /(?:^|\s)(?:language|lang|highlight-source|highlight-text)-([\w+#.-]+)/.exec(
			el.className
		)?.[1];
		const language = named ?? el.getAttribute('data-language') ?? el.getAttribute('data-lang');
		if (language) return safeLanguage(language.replace(/^html-basic$/, 'html'));
	}
	// In the block, above its code, by itself.
	const walk = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
	let first = walk.nextNode();
	while (first && !words(first)) first = walk.nextNode();
	if (code === pre || !first || code.contains(first)) return null;
	return /^[\w+#-]{1,20}$/.test(words(first)) ? safeLanguage(words(first).toLowerCase()) : null;
}

/** Blocks of code as they are written, with nothing of the bar that a page puts over them. */
function codeBlocks(root: ParentNode & Node) {
	for (const pre of root.querySelectorAll('pre')) {
		const codes = pre.querySelectorAll('code');
		const code = codes.length === 1 ? codes[0] : pre;
		const language = languageOf(code, pre, root);
		const text = codeOf(code);
		// Around it: the same, and what copies it.
		let at: Element = pre;
		for (let up = 0; up < 4; up++) {
			const around: ParentNode | null = at.parentNode;
			if (!around || isList(around as Node) || tagOf(around as Node) === 'li') break;
			const isBar = (n: Node) =>
				/^(?:button|clipboard-copy)$/.test(tagOf(n)) ||
				(/^(?:div|span|figcaption|header)$/.test(tagOf(n)) &&
					(COPY.test(words(n)) ||
						(!!language && isName(words(n).replace(/ ?Copy( code)?$/, ''), language))));
			const above = at.previousElementSibling;
			if (above && isBar(above)) {
				// Two of them, as a name beside a button.
				const next = above.previousElementSibling;
				above.remove();
				if (next && isBar(next)) next.remove();
			}
			const below = at.nextElementSibling;
			if (below?.matches('button, clipboard-copy, .zeroclipboard-container')) below.remove();
			if (around === root || [...around.childNodes].some((n) => n !== at && words(n))) break;
			at = around as Element;
		}
		pre.replaceWith(
			make('pre', {}, make('code', language ? { class: `language-${language}` } : {}, text))
		);
	}
}

/** Formulas as Markdown has them, which a page draws and also has in it for screen readers. */
function formulas(root: ParentNode) {
	for (const el of root.querySelectorAll('.katex-display, .katex, math')) {
		if (!root.contains(el)) continue;
		const math = el.matches('math') ? el : el.querySelector('math');
		const source = math && mathSource(math);
		if (!source) continue;
		const isBlock = el.matches('.katex-display') || math.getAttribute('display') === 'block';
		if (isBlock) el.replaceWith(make('pre', {}, make('code', { class: 'language-math' }, source)));
		else el.replaceWith('$', make('code', {}, source), '$');
	}
}

/** GitHub's note, tip and warning boxes. */
function boxes(root: ParentNode) {
	for (const el of root.querySelectorAll('.markdown-alert')) {
		const kind = /markdown-alert-(note|tip|important|warning|caution)\b/.exec(el.className)?.[1];
		if (!kind) continue;
		el.querySelector('.markdown-alert-title')?.remove();
		el.replaceWith(make('aside', { 'data-callout': '', 'data-kind': kind }, ...el.childNodes));
	}
}

/** What the editor reads of what another app's page put on the clipboard. */
export function readable(html: string): string {
	// Copied from an editor like this one, it says itself what it is.
	if (/\sdata-pm-slice=/.test(html)) return html;
	if (!/<li|<pre|<math|markdown-alert/i.test(html)) return html;
	const page = document.createElement('template');
	page.innerHTML = html;
	const root = page.content;
	formulas(root);
	codeBlocks(root);
	boxes(root);
	checklists(root);
	return page.innerHTML;
}

/** Whether a page's piece has nothing in it but words: an editor's colors, a wrapper. */
export const onlyWords = (html: string) =>
	!/<(?:[uo]l|li|table|h[1-6]|blockquote|pre|code|strong|b|em|i|del|s|a|img|hr|input|math)[\s>/]/i.test(
		html
	);
