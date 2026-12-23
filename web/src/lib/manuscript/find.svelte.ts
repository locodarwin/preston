// Find and replace over the book: what is found, which of it is left out, and
// replacing the rest in one step. FindPanel.svelte shows it.
/* eslint-disable svelte/prefer-svelte-reactivity -- each set and map is replaced whole, never changed where it is shown */
import type { Node as PNode } from '@tiptap/pm/model';
import { TextSelection, type Transaction } from '@tiptap/pm/state';
import type { Manuscript } from './manuscript';
import type { Layer } from './marks';
import { Patterns } from './patterns';
import { compile, matches, snippet, type Query, type Range, type Snippet } from './search';

export type Scope = 'section' | 'chapter' | 'book';

export interface Match {
	key: string;
	sectionId: string;
	/** The line it is in, and where in it. */
	line: PNode;
	at: Range;
	/** Where the line starts, from the start of the section's text. */
	start: number;
	snippet: Snippet;
	/** What it becomes, for a pattern's replacement. */
	becomes: string | null;
}

/** Past this many the list says so and stops: they are all still counted and replaced. */
export const LISTED = 200;

const textOf = (line: PNode) => line.textBetween(0, line.content.size, undefined, '\ufffc');
const NONE: Range[] = [];

export class Finder {
	query = $state<Query>({ text: '', matchCase: false, wholeWord: false, pattern: false });
	replacement = $state('');
	scope = $state<Scope>('book');
	found = $state.raw<Match[]>([]);
	/** The matches left out of Replace, by key. */
	left = $state.raw<ReadonlySet<string>>(new Set());
	current = $state(-1);
	/** Why nothing can be found: the pattern cannot be read, or takes too long. */
	problem = $state('');
	busy = $state(false);
	/** How many Replace will replace. */
	count = $derived(this.found.reduce((n, m) => n + (this.left.has(m.key) ? 0 : 1), 0));

	#patterns = new Patterns();
	#cache = new WeakMap<PNode, Range[]>();
	#run = 0;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#open = false;
	#ends: (() => void)[] = [];
	#searched: PNode | null = null;
	/** The section the search started from, which "this scene" and "this chapter" are about. */
	#from: string | null = null;

	constructor(readonly book: Manuscript) {
		this.#ends.push(
			book.on('change', () => {
				if (this.#open && this.query.text && book.state.doc !== this.#searched)
					this.searchSoon(250);
			})
		);
	}

	open() {
		this.#open = true;
		this.#from = this.book.here;
		const { selection } = this.book.state;
		const { from, to } = selection;
		// A few words selected are what to look for.
		if (to > from && selection.$from.sameParent(selection.$to) && to - from <= 200)
			this.query = { ...this.query, text: this.book.state.doc.textBetween(from, to) };
		void this.search(from);
	}
	close() {
		this.#open = false;
		this.#run++;
		clearTimeout(this.#timer);
		this.found = [];
		this.current = -1;
		this.busy = false;
		this.book.setLayer('find', null);
	}
	destroy() {
		this.close();
		for (const end of this.#ends) end();
		this.#patterns.close();
	}

	searchSoon(wait = 120) {
		clearTimeout(this.#timer);
		this.#timer = setTimeout(() => void this.search(), wait);
	}

	#sections(): Set<string> | null {
		if (this.scope === 'book') return null;
		const placed = this.book.placed();
		const from = placed.find((p) => p.row.id === (this.#from ?? this.book.here));
		if (!from) return null;
		if (this.scope === 'section') return new Set([from.row.id]);
		let top = from;
		while (top.row.kind === 'scene' && top.parentId) {
			const up = placed.find((p) => p.row.id === top.parentId);
			if (!up) break;
			top = up;
		}
		const all = new Set([top.row.id]);
		for (const p of placed) if (p.parentId && all.has(p.parentId)) all.add(p.row.id);
		return all;
	}

	/** Looks through the book. near is where to begin from: the first match after it is the current one. */
	async search(near?: number) {
		clearTimeout(this.#timer);
		const run = ++this.#run;
		const q = { ...this.query };
		const asked = compile(q);
		this.problem = asked && 'error' in asked ? asked.error : '';
		if (!asked || 'error' in asked) {
			this.found = [];
			this.current = -1;
			this.busy = false;
			this.book.setLayer('find', null);
			return;
		}
		const { doc } = this.book.state;
		const only = this.#sections();
		const lines: { id: string; line: PNode; start: number; text: string }[] = [];
		doc.forEach((section) => {
			if (only && !only.has(section.attrs.id)) return;
			section.descendants((n, pos) => {
				if (!n.isTextblock) return true;
				if (n.content.size)
					lines.push({ id: section.attrs.id, line: n, start: pos + 1, text: textOf(n) });
				return false;
			});
		});
		let found: Range[][];
		let filled: string[][] | null = null;
		if (q.pattern) {
			this.busy = true;
			try {
				const a = await this.#patterns.ask({
					lines: lines.map((l) => l.text),
					source: asked.re.source,
					flags: asked.re.flags,
					template: this.replacement
				});
				if (run !== this.#run) return;
				found = a.found;
				filled = a.filled;
			} catch (err) {
				if (run !== this.#run) return;
				this.busy = false;
				this.problem = err instanceof Error ? err.message : '';
				this.found = [];
				this.current = -1;
				this.book.setLayer('find', null);
				return;
			}
			this.busy = false;
		} else found = lines.map((l) => matches(l.text, asked.re));

		const cache = (this.#cache = new WeakMap());
		const out: Match[] = [];
		const nth = new Map<string, number>();
		lines.forEach((l, i) => {
			cache.set(l.line, found[i]);
			found[i].forEach((at, k) => {
				const n = nth.get(l.id) ?? 0;
				nth.set(l.id, n + 1);
				out.push({
					key: `${l.id} ${n}`,
					sectionId: l.id,
					line: l.line,
					at,
					start: l.start,
					snippet: out.length < LISTED ? snippet(l.text, at) : { before: '', match: '', after: '' },
					becomes: filled ? filled[i][k] : null
				});
			});
		});
		this.#searched = doc;
		const was = this.found[this.current];
		this.found = out;
		if (this.left.size)
			this.left = new Set(out.filter((m) => this.left.has(m.key)).map((m) => m.key));
		if (near !== undefined) {
			const i = out.findIndex((m) => (this.#place(m)?.from ?? -1) >= near);
			this.current = out.length ? Math.max(0, i) : -1;
		} else {
			const same = was ? out.findIndex((m) => m.key === was.key) : -1;
			this.current = out.length ? Math.max(0, same) : -1;
		}
		this.#mark();
	}

	#mark() {
		const now = this.found[this.current];
		const layer: Layer = {
			class: 'ms-match',
			ranges: (line, id) => {
				const all = this.#cache.get(line) ?? NONE;
				if (!now || now.line !== line || now.sectionId !== id) return all;
				return all.map((r) =>
					r.from === now.at.from ? { ...r, class: 'ms-match ms-match-now' } : r
				);
			}
		};
		this.book.setLayer('find', layer);
	}

	/** Where a match is in the document now, or null when its line has changed. */
	#place(m: Match): { from: number; to: number } | null {
		const at = this.book.find(m.sectionId);
		if (!at) return null;
		const start = at.pos + 1 + m.start;
		if (start > this.book.state.doc.content.size) return null;
		if (this.book.state.doc.resolve(start).parent !== m.line) return null;
		return { from: start + m.at.from, to: start + m.at.to };
	}

	/** Shows a match in the text. The cursor stays in the panel. */
	show(i: number) {
		const m = this.found[i];
		const at = m && this.#place(m);
		if (!at || this.book.closed) return;
		this.current = i;
		const { tr } = this.book.state;
		this.book.view.dispatch(
			tr.setSelection(TextSelection.create(tr.doc, at.from, at.to)).scrollIntoView()
		);
		this.#mark();
	}
	next(way: 1 | -1 = 1) {
		const n = this.found.length;
		if (n) this.show((this.current + way + n) % n);
	}

	toggle(key: string) {
		const left = new Set(this.left);
		if (!left.delete(key)) left.add(key);
		this.left = left;
	}
	all(on: boolean) {
		this.left = new Set(on ? [] : this.found.map((m) => m.key));
	}

	#put(tr: Transaction, m: Match, from: number, to: number) {
		const text = m.becomes ?? this.replacement;
		if (text) tr.insertText(text, from, to);
		else tr.delete(from, to);
	}

	/** Replaces the current match and goes to the next. */
	async replaceOne() {
		if (this.book.readOnly) return;
		await this.#fresh();
		const m = this.found[this.current];
		const at = m && this.#place(m);
		if (!at || this.book.closed || this.book.locked(m.sectionId)) return;
		const { tr } = this.book.state;
		this.#put(tr, m, at.from, at.to);
		this.book.view.dispatch(tr);
		await this.search(tr.mapping.map(at.to));
		if (this.current >= 0) this.show(this.current);
	}

	/** Replaces every match that is not left out, as one step of undo. Returns how many. */
	async replaceAll(): Promise<number> {
		await this.book.whole();
		if (this.book.readOnly) return 0;
		await this.#fresh();
		if (this.book.closed) return 0;
		const { tr } = this.book.state;
		const starts = new Map<string, number>();
		tr.doc.forEach((s, pos) => starts.set(s.attrs.id, pos + 1));
		let n = 0;
		for (let i = this.found.length - 1; i >= 0; i--) {
			const m = this.found[i];
			const section = starts.get(m.sectionId);
			if (section === undefined || this.left.has(m.key) || this.book.locked(m.sectionId)) continue;
			const line = section + m.start;
			this.#put(tr, m, line + m.at.from, line + m.at.to);
			n++;
		}
		// Looking for addresses to link in every change takes longer than all the rest.
		if (n) this.book.view.dispatch(tr.setMeta('preventAutolink', true));
		// The page shows it first, and then the list is made again.
		await new Promise((done) => setTimeout(done));
		await this.search();
		return n;
	}

	/** Searches again if anything has changed since. */
	async #fresh() {
		if (this.book.state.doc !== this.#searched || this.query.pattern) await this.search();
	}
}
