// The LaTeX of a formula that was copied from a page. The page has its source too, but a
// browser leaves out of a copy what doesn't show, and that is the source. So it is written
// again from the MathML beside it. KaTeX reads signs such as ∑ and ≤ as they are.

const VARIANTS: Record<string, string> = {
	bold: 'mathbf',
	'double-struck': 'mathbb',
	script: 'mathcal',
	fraktur: 'mathfrak',
	'sans-serif': 'mathsf',
	monospace: 'mathtt',
	normal: 'mathrm'
};
const ACCENTS: Record<string, string> = {
	'^': 'hat',
	ˆ: 'hat',
	'~': 'tilde',
	'˜': 'tilde',
	ˉ: 'bar',
	'‾': 'overline',
	'¯': 'overline',
	'⃗': 'vec',
	'→': 'vec',
	'˙': 'dot',
	'¨': 'ddot',
	'⏞': 'overbrace'
};
/** The few signs that KaTeX doesn't read as they are. */
const SIGNS: Record<string, string> = {
	'−': '-',
	'∅': '\\emptyset',
	'⊥': '\\perp',
	'′': "'"
};
const NAMED =
	/^(?:sin|cos|tan|cot|sec|csc|sinh|cosh|tanh|arcsin|arccos|arctan|log|ln|lg|exp|min|max|sup|inf|lim|det|dim|ker|deg|gcd|arg|Pr)$/;
/** The signs that take their limits above and below, or beside them, by themselves. */
const LIMITS =
	/^(?:[∑∏∐⋃⋂⨁⨂⋁⋀∫∬∭∮]|\\(?:lim|max|min|sup|inf|det|gcd|Pr)|\\underbrace\{.*\}|\\operatorname\{.*\})\s*$/;

const escaped = (s: string) => s.replace(/\\/g, '\\backslash ').replace(/[{}%$#&_]/g, '\\$&');
const group = (s: string) => `{${s.trim()}}`;

function row(nodes: Iterable<Element>): string {
	let out = '';
	for (const n of nodes) {
		const next = source(n);
		// A name such as \sin ends where no letter follows.
		out += /\\[A-Za-z]+$/.test(out) && /^[A-Za-z]/.test(next) ? ` ${next}` : next;
	}
	return out;
}

function source(el: Element): string {
	const kids = [...el.children];
	const text = (el.textContent ?? '').replace(/[\u2061-\u2064\u200b]/g, '');
	const at = (i: number) => (kids[i] ? source(kids[i]) : '');
	switch (el.localName) {
		case 'annotation':
		case 'annotation-xml':
			return '';
		case 'mi': {
			const name = text.trim();
			if (NAMED.test(name)) return `\\${name}`;
			if ([...name].length > 1) return `\\operatorname{${escaped(name)}}`;
			if (Object.hasOwn(SIGNS, name)) return SIGNS[name];
			const variant = VARIANTS[el.getAttribute('mathvariant') ?? ''];
			return variant && /[A-Za-z0-9]/.test(name) ? `\\${variant}{${name}}` : escaped(name);
		}
		case 'mn': {
			const variant = VARIANTS[el.getAttribute('mathvariant') ?? ''];
			return variant ? `\\${variant}{${escaped(text.trim())}}` : escaped(text.trim());
		}
		case 'mo': {
			const sign = text.trim();
			if (Object.hasOwn(SIGNS, sign)) return SIGNS[sign];
			return NAMED.test(sign) ? `\\${sign}` : escaped(sign);
		}
		case 'mtext':
			return text.trim() ? `\\text{${escaped(text.replaceAll('\u00a0', ' '))}}` : '\\ ';
		case 'mspace':
			return /\blinebreak/.test(el.outerHTML) ? '\\\\ ' : '\\,';
		case 'msup':
			if (/^'+$/.test(at(1))) return base(at(0)) + at(1);
			return `${base(at(0))}^${group(at(1))}`;
		case 'msub':
			return `${base(at(0))}_${group(at(1))}`;
		case 'msubsup':
		case 'munderover':
			return `${base(at(0))}_${group(at(1))}^${group(at(2))}`;
		case 'munder':
			if (kids[1]?.textContent?.trim() === '⏟') return `\\underbrace${group(at(0))}`;
			return LIMITS.test(at(0))
				? `${at(0)}_${group(at(1))}`
				: `\\underset${group(at(1))}${group(at(0))}`;
		case 'mover': {
			const accent = ACCENTS[(kids[1]?.textContent ?? '').trim()];
			if (accent) return `\\${accent}${group(at(0))}`;
			return LIMITS.test(at(0))
				? `${at(0)}^${group(at(1))}`
				: `\\overset${group(at(1))}${group(at(0))}`;
		}
		case 'mfrac':
			return el.getAttribute('linethickness')?.startsWith('0')
				? `{${at(0)} \\atop ${at(1)}}`
				: `\\frac${group(at(0))}${group(at(1))}`;
		case 'msqrt':
			return `\\sqrt${group(row(kids))}`;
		case 'mroot':
			return `\\sqrt[${at(1)}]${group(at(0))}`;
		case 'mtable': {
			const rows = kids.map((r) => [...r.children].map((c) => source(c)).join(' & '));
			return `\\begin{matrix} ${rows.join(' \\\\ ')} \\end{matrix}`;
		}
		case 'mrow': {
			// Brackets as high as what is in them, one of which may be left out.
			const isFence = (k?: Element) =>
				k?.localName === 'mo' && k.getAttribute('fence') === 'true' && !k.hasAttribute('stretchy');
			// A list of cases has only the first.
			const last = isFence(kids.at(-1)) ? kids.length - 1 : kids.length;
			if (!isFence(kids[0]) || last < 2 || (last === kids.length && last > 2)) return row(kids);
			return `\\left${at(0) || '.'} ${row(kids.slice(1, last))} \\right${at(last) || '.'}`;
		}
		default:
			return kids.length ? row(kids) : escaped(text.trim());
	}
}
/** What a power stands on: more than one sign goes in braces. */
const base = (s: string) =>
	[...s].length === 1 || /^\\[A-Za-z]+(?:\{[^{}]*\})?$/.test(s) ? s : group(s);

/** A formula's source as LaTeX, or '' for one with nothing in it. */
export function mathSource(math: Element): string {
	const own = math.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim();
	return own || source(math).trim();
}
