// The CSS that docx-preview writes for a Word file, let through by what it writes: its
// properties, its selectors and its kinds of values, and no other. It puts colors, fonts and
// names in as the file has them. The worker lets only harmless ones get that far
// (wordXml.ts), and this holds should one get past it.

const PROPS = new Set(
	[
		'color background-color background direction display float height hyphens line-height min-height',
		'overflow-wrap table-layout text-align text-indent text-transform transform vertical-align width',
		'word-spacing writing-mode clip-path position left top',
		'font-family font-size font-style font-variant font-weight',
		'text-decoration text-decoration-color text-decoration-style',
		'margin margin-top margin-right margin-bottom margin-left margin-inline-start margin-inline-end',
		'padding padding-top padding-right padding-bottom padding-left',
		'border border-top border-right border-bottom border-left border-spacing border-collapse',
		'column-count column-gap column-rule list-style-position list-style-type',
		'content counter-increment counter-reset counter-set'
	]
		.join(' ')
		.split(' ')
);

/** `.docx`, `.docx p`, `p.docx_name`, `table.docx_name tr.first-row td p`, `p.docx-num-1-0:before`. */
const SELECTOR =
	/^(?=.*\.docx)(\.docx )?[a-z]*(\.docx[\p{L}\p{N}_-]*)?( (tr|td|p|span)(\.[a-z-]+)?){0,3}(:before)?$/u;
const PLACES = /^(:root|\.docx-wrapper)$/;
const isOwn = (selector: string) =>
	selector
		.split(',')
		.map((s) => s.trim())
		.every((s) => s && (SELECTOR.test(s) || PLACES.test(s)));

/** What may be written with parentheses. */
const FUNCTIONS = /\b(calc|rgba?|rotate|scale|rect|counter)\(|\bvar\(--docx-/g;
const COUNTERS = /^\s*(docx-num-[\w-]+ -?\d+\s*)+$/;
const PICTURE = /^url\(blob:https?:\/\/[\w.:[\]-]+\/[\w-]+\)$/;

const checked = new Map<string, boolean>();
/** Whether a value is of a kind that docx-preview writes for a property. */
function isSafe(key: string, value: string): boolean {
	if (key.startsWith('--docx-')) {
		if (PICTURE.test(value)) return true;
	} else if (!PROPS.has(key)) return false;
	if (key === 'position') return /^(relative|absolute)$/.test(value);
	if (key === 'display') return /^(none|block|inline-block|list-item)$/.test(value);
	if (value.length > 500) return key === 'counter-reset' && COUNTERS.test(value);
	// The words between a list's numbers are in quotes, and so are the names of fonts.
	const bare = value
		.replace(key === 'content' ? /"[^"\n]*"|' '/g : /'[^'"\\\n]*'/g, '')
		.replace(FUNCTIONS, '');
	return /^[\p{L}\p{N}\s.,%#+_()-]*$/u.test(bare) && !/\w\(/.test(bare);
}
function isKnown(key: string, value: string): boolean {
	const both = `${key}:${value}`;
	let is = checked.get(both);
	if (is === undefined) {
		if (checked.size > 5_000) checked.clear();
		checked.set(both, (is = isSafe(key, value)));
	}
	return is;
}

/** An element's own style, given as an object. */
export function safeStyle(style: object): [string, string][] {
	const out: [string, string][] = [];
	for (const [name, given] of Object.entries(style)) {
		if (given == null) continue;
		const key = name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
		const value = String(given).trim();
		if (isKnown(key, value)) out.push([key, value]);
	}
	return out;
}

/** docx-preview's rules, less any that a file slipped into them. */
export function safeRules(css: string): string {
	const out: string[] = [];
	const rule = /\s*([^{}"]+)\{((?:"[^"]*"|[^"{}])*)\}/y;
	for (let at = 0; at < css.length;) {
		rule.lastIndex = at;
		const r = rule.exec(css);
		if (!r) {
			// No rule of docx-preview's: on to what comes after it.
			at = css.indexOf('}', at) + 1;
			if (!at) break;
			continue;
		}
		at = rule.lastIndex;
		if (!isOwn(r[1].trim())) continue;
		const kept: string[] = [];
		const part = /\s*([\w-]+)\s*:((?:"[^"]*"|[^";])*)(?:;|$)/y;
		for (let d = part.exec(r[2]); d; d = part.exec(r[2]))
			if (isKnown(d[1], d[2].trim())) kept.push(`${d[1]}: ${d[2].trim()};`);
		if (kept.length) out.push(`${r[1].trim()} { ${kept.join(' ')} }`);
	}
	return out.join('\n');
}
