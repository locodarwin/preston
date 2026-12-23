// The details some programs keep above a Markdown file's text, between two
// lines of ---: "title: The Oar", "tags: [sea, rope]". Only as much of YAML as
// people write there is read; anything else keeps its words as typed.

export interface FrontMatter {
	/** Each name with its value; the parts of a list are a line each. */
	fields: [string, string][];
	/** The text under it. */
	body: string;
}

/** The value a name has, whichever of these it goes by; '' for none. */
export const field = (front: FrontMatter, ...names: string[]) =>
	front.fields.find(([k]) => names.includes(k.toLowerCase()))?.[1].trim() ?? '';

function unquote(s: string): string {
	const t = s.trim();
	if (/^"(?:[^"\\]|\\.)*"$/.test(t))
		try {
			return String(JSON.parse(t));
		} catch {
			return t.slice(1, -1);
		}
	if (/^'(?:[^']|'')*'$/.test(t)) return t.slice(1, -1).replace(/''/g, "'");
	return t.replace(/\s+#\s.*$/, '');
}

export function readFrontMatter(source: string): FrontMatter {
	const none = { fields: [], body: source };
	const m = /^---[ \t]*\n([\s\S]{0,100000}?)\n(?:---|\.\.\.)[ \t]*(?:\n|$)/.exec(source);
	if (!m) return none;
	const fields: [string, string][] = [];
	for (const line of m[1].split('\n')) {
		if (!line.trim() || /^\s*#/.test(line)) continue;
		const pair = /^([\p{L}\p{N}_][\p{L}\p{N}_ .-]{0,80}?)[ \t]*:(?:[ \t]+(.*))?$/u.exec(line);
		if (pair) {
			const value = (pair[2] ?? '').trim();
			const list = /^\[(.*)\]$/.exec(value);
			const parts = list?.[1].match(/\s*(?:"(?:[^"\\]|\\.)*"|'[^']*')\s*(?=,|$)|[^,]+/g) ?? [];
			// A | or > alone says that lines of text follow.
			const plain = /^[|>][+-]?$/.test(value) ? '' : unquote(value);
			fields.push([pair[1].trim(), list ? parts.map(unquote).filter(Boolean).join('\n') : plain]);
			continue;
		}
		// More of the one before: a list's part, or a line of longer text.
		const last = fields.at(-1);
		if (!last || !/^(?:\s+|- )/.test(line)) return none;
		const more = unquote(line.trim().replace(/^-\s+/, ''));
		last[1] = last[1] ? `${last[1]}\n${more}` : more;
	}
	return fields.length ? { fields, body: source.slice(m[0].length) } : none;
}
