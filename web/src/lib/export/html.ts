// Notes as HTML: words and shapes only, written from what a note holds. Nothing in a note is
// ever put in as HTML, so nothing in one can run.
import type { JSONContent } from '@tiptap/core';
import katex from 'katex';
import { CALLOUT_NAMES, type CalloutKind } from './names';
import {
	FONT_STACKS,
	NOTE_SCALE,
	SIZE_SCALE,
	type NoteFont,
	type NoteSize
} from '../docs/formatting';
import type { Job } from './job';
import { HIGHLIGHT_HEX, inInk, PAGE_CSS } from './look';
import type { Exported, ExportedNote } from './source';

export const escape = (s: string) =>
	s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`).replace(/\0/g, '');

/** Where things are, from the page that is being written. */
export interface Places {
	/** The address of a note's page, or null for one that has none. */
	note(to: ExportedNote): string | null;
	/** The address of a file, or null if it does not come along. */
	file(path: string): Promise<string | null>;
	/** The address of a picture. */
	picture(path: string): Promise<string | null>;
}

type Attrs = Record<string, unknown>;
const num = (v: unknown, most: number) => {
	const n = Math.round(Number(v));
	return n > 1 && n <= most ? n : 1;
};
const share = (layout: unknown, i: number) => {
	const n = Number(String(layout ?? '').split(':')[i]);
	return n > 0 && n < 10 ? n : 1;
};

/** What math looks like, or its source where that has a mistake. */
export function formula(source: string, isBlock: boolean): string {
	try {
		if (source.length > 5000) throw new Error('too long');
		const made = katex
			.renderToString(source, {
				output: 'mathml',
				throwOnError: true,
				trust: false,
				strict: 'ignore',
				maxExpand: 500,
				maxSize: 20,
				displayMode: isBlock
			})
			.replace(/^<span class="katex">([\s\S]*)<\/span>$/, '$1');
		// What goes too deep ends the page that shows it (docs/mathDraw.ts).
		let depth = 0;
		for (const [tag] of made.matchAll(/<\/?[a-z][^>]*>/g)) {
			if (tag.startsWith('</')) depth--;
			else if (!tag.endsWith('/>') && ++depth > 300) throw new Error('too deep');
		}
		return made;
	} catch {
		return isBlock ? `<pre><code>${escape(source)}</code></pre>` : `<code>${escape(source)}</code>`;
	}
}

class NoteText {
	constructor(
		private from: Exported,
		private note: ExportedNote,
		private at: Places,
		private job: Job,
		private readonly shown: Set<string>
	) {}

	async all(nodes: JSONContent[] | undefined): Promise<string> {
		let out = '';
		for (const n of nodes ?? []) out += await this.block(n);
		return out;
	}

	async block(n: JSONContent): Promise<string> {
		const attrs: Attrs = n.attrs ?? {};
		const inner = () => this.all(n.content);
		switch (n.type) {
			case 'paragraph': {
				const lone = n.content?.filter((c) => c.type !== 'text' || c.text?.trim());
				if (lone?.length === 1 && lone[0].type === 'image')
					return this.picture(lone[0].attrs, true);
				const sound = await this.sound(lone);
				if (sound) return sound;
				return `<p>${(await this.inline(n.content)) || '<br>'}</p>\n`;
			}
			case 'heading': {
				const level = Math.min(6, num(attrs.level, 6));
				return `<h${level}>${await this.inline(n.content)}</h${level}>\n`;
			}
			case 'horizontalRule':
				return '<hr>\n';
			case 'blockquote':
				return `<blockquote>${await inner()}</blockquote>\n`;
			case 'bulletList':
				return `<ul>${await inner()}</ul>\n`;
			case 'orderedList': {
				const start = Math.round(Number(attrs.start));
				const type = /^[aAiI1]$/.test(String(attrs.type)) ? ` type="${attrs.type}"` : '';
				return `<ol${start >= 0 && start !== 1 ? ` start="${start}"` : ''}${type}>${await inner()}</ol>\n`;
			}
			case 'listItem':
				return `<li>${await inner()}</li>`;
			case 'taskList':
				return `<ul class="tasks">${await inner()}</ul>\n`;
			case 'taskItem':
				return `<li><input type="checkbox" disabled${attrs.checked === true ? ' checked' : ''}><div>${await inner()}</div></li>`;
			case 'codeBlock':
				return this.code(n);
			case 'table':
				return `<table>${await inner()}</table>\n`;
			case 'tableRow':
				return `<tr>${await inner()}</tr>`;
			case 'tableCell':
			case 'tableHeader': {
				const tag = n.type === 'tableCell' ? 'td' : 'th';
				const [col, row] = [num(attrs.colspan, 100), num(attrs.rowspan, 1000)];
				const align = /^(?:center|right)$/.test(String(attrs.align))
					? ` style="text-align:${attrs.align}"`
					: '';
				return `<${tag}${col > 1 ? ` colspan="${col}"` : ''}${row > 1 ? ` rowspan="${row}"` : ''}${align}>${await inner()}</${tag}>`;
			}
			case 'callout': {
				const kind = (attrs.kind as string) in CALLOUT_NAMES ? (attrs.kind as CalloutKind) : 'note';
				return `<aside class="${kind}"><strong class="kind">${CALLOUT_NAMES[kind]}</strong>${await inner()}</aside>\n`;
			}
			case 'columns': {
				let out = '<div class="columns">';
				for (const [i, c] of (n.content ?? []).entries())
					out += `<div style="flex:${share(attrs.layout, i)}">${await this.all(c.content)}</div>`;
				return `${out}</div>\n`;
			}
			case 'fold': {
				const [title, ...rest] = n.content ?? [];
				// Open, so that print has what is in it and a search finds it.
				return `<details open><summary>${await this.inline(title?.content)}</summary>${await this.all(rest)}</details>\n`;
			}
			case 'drawingEmbed':
				return this.picture({ ...attrs, alt: attrs.name }, true);
			case 'noteStyle':
				return '';
			default:
				return n.content ? inner() : '';
		}
	}

	/** The player of a paragraph that is a sound of the note's, as in the app (docs/audioLine.ts). */
	async sound(nodes: JSONContent[] = []): Promise<string | null> {
		const link = nodes[0]?.marks?.find((m) => m.type === 'link')?.attrs;
		const to = link && this.from.target(this.note, String(link.href ?? ''));
		if (!to || !('file' in to)) return null;
		if (link.title !== 'Audio' && !/\.(?:mp3|m4a|wav|ogg|oga|opus|flac|aac|weba)$/i.test(to.file))
			return null;
		for (const n of nodes)
			if (n.marks?.find((m) => m.type === 'link')?.attrs?.href !== link.href) return null;
		const at = await this.at.file(to.file);
		if (!at) return null;
		return `<p>${await this.inline(nodes)}<br><audio controls preload="none" src="${escape(at)}"></audio></p>\n`;
	}

	async code(n: JSONContent): Promise<string> {
		const source = (n.content ?? []).map((c) => c.text ?? '').join('');
		const language = String(n.attrs?.language ?? '').toLowerCase();
		if (language === 'math') return `<p>${formula(source, true)}</p>\n`;
		if (language === 'mermaid') {
			const svg = await this.job.ask({ ask: 'diagram', source });
			if (svg)
				return `<figure><img alt="Diagram" style="width:auto;margin:auto" src="${svgAddress(inInk(svg))}"></figure>\n`;
		}
		return `<pre><code>${escape(source)}</code></pre>\n`;
	}

	async picture(attrs: Attrs | undefined, alone: boolean): Promise<string> {
		const src = String(attrs?.src ?? '');
		const alt = escape(String(attrs?.alt ?? ''));
		const to = this.from.target(this.note, src);
		if (to && 'file' in to) this.shown.add(to.file);
		const at = to && 'file' in to ? await this.at.picture(to.file) : null;
		// One from somewhere else on the web is a link: a page that is opened fetches nothing.
		if (!at) {
			const link =
				to && 'href' in to ? `<a href="${escape(to.href)}">${alt || escape(to.href)}</a>` : '';
			const said = link || (alt ? `<em>${alt}</em>` : '');
			return alone && said ? `<p>${said}</p>\n` : said;
		}
		const size = Number(attrs?.size);
		const width = size >= 10 && size <= 100 ? `width:${Math.round(size)}%` : '';
		if (!alone) return `<img src="${escape(at)}" alt="${alt}"${width ? ` style="${width}"` : ''}>`;
		const side = /^(?:left|center|right)$/.test(String(attrs?.side))
			? ` class="${attrs!.side}"`
			: '';
		const caption = String(attrs?.caption ?? '').trim();
		const fits = width || 'width:fit-content';
		return `<figure${side} style="${fits}"><img src="${escape(at)}" alt="${alt}">${caption ? `<figcaption>${escape(caption)}</figcaption>` : ''}</figure>\n`;
	}

	async inline(nodes: JSONContent[] | undefined): Promise<string> {
		let out = '';
		const list = nodes ?? [];
		for (let i = 0; i < list.length; i++) {
			const n = list[i];
			if (n.type === 'hardBreak') out += '<br>';
			else if (n.type === 'image') out += await this.picture(n.attrs, false);
			else if (n.type === 'text') {
				const isMath =
					n.marks?.some((m) => m.type === 'code') &&
					list[i - 1]?.text?.endsWith('$') &&
					list[i + 1]?.text?.startsWith('$');
				if (isMath) {
					out = out.replace(/\$$/, '') + formula(n.text ?? '', false);
					list[i + 1] = { ...list[i + 1], text: list[i + 1].text!.slice(1) };
				} else out += await this.words(n);
			}
		}
		return out;
	}

	async words(n: JSONContent): Promise<string> {
		let s = escape(n.text ?? '');
		if (!s) return '';
		let link = '';
		for (const m of n.marks ?? []) {
			const attrs: Attrs = m.attrs ?? {};
			if (m.type === 'bold') s = `<strong>${s}</strong>`;
			else if (m.type === 'italic') s = `<em>${s}</em>`;
			else if (m.type === 'strike') s = `<s>${s}</s>`;
			else if (m.type === 'underline') s = `<u>${s}</u>`;
			else if (m.type === 'code') s = `<code>${s}</code>`;
			else if (m.type === 'highlight') {
				const hex = HIGHLIGHT_HEX[attrs.color as never] ?? HIGHLIGHT_HEX.yellow;
				s = `<mark style="background:#${hex}">${s}</mark>`;
			} else if (m.type === 'textStyle') {
				const font = Object.hasOwn(FONT_STACKS, String(attrs.font))
					? `font-family:${FONT_STACKS[attrs.font as NoteFont]};`
					: '';
				const size = Object.hasOwn(SIZE_SCALE, String(attrs.size))
					? `font-size:${SIZE_SCALE[attrs.size as 'small']}em`
					: '';
				if (font || size) s = `<span style="${font}${size}">${s}</span>`;
			} else if (m.type === 'link') link = String(attrs.href ?? '');
		}
		const at = link && (await this.address(link));
		return at ? `<a href="${escape(at)}">${s}</a>` : s;
	}

	async address(href: string): Promise<string | null> {
		const to = this.from.target(this.note, href);
		if (!to) return null;
		if ('href' in to) return to.href;
		return 'note' in to ? this.at.note(to.note) : this.at.file(to.file);
	}
}

/** An SVG as an address. As a picture nothing in it runs or loads. */
export const svgAddress = (svg: string) =>
	`data:image/svg+xml,${encodeURIComponent(svg).replace(/'/g, '%27')}`;

/** A note as an article: its name, what it has beside its text, the text, and its files. */
export async function writeNote(
	from: Exported,
	note: ExportedNote,
	at: Places,
	job: Job,
	id = ''
): Promise<string> {
	const doc = await from.text(note, (md) => job.markdown(md));
	const shown = new Set<string>();
	const w = new NoteText(from, note, at, job, shown);
	const style = doc.content?.find((n) => n.type === 'noteStyle')?.attrs;
	const looks = [
		Object.hasOwn(FONT_STACKS, String(style?.font))
			? `font-family:${FONT_STACKS[style!.font as NoteFont]}`
			: '',
		Object.hasOwn(NOTE_SCALE, String(style?.size))
			? `font-size:${NOTE_SCALE[style!.size as NoteSize]}em`
			: ''
	].filter(Boolean);
	const text = await w.all(doc.content);
	const about = [
		note.place && `<p>${escape(note.place)}</p>`,
		note.aliases.length && `<p>Also called ${escape(note.aliases.join(', '))}</p>`,
		note.tags.length && `<p>${escape(note.tags.map((t) => `#${t}`).join(' '))}</p>`,
		note.fields.length &&
			`<table>${note.fields.map((f) => `<tr><th>${escape(f.name)}</th><td>${escape(f.value)}</td></tr>`).join('')}</table>`
	]
		.filter(Boolean)
		.join('');
	let files = '';
	for (const f of note.files) {
		if (shown.has(f.path)) continue;
		const to = await at.file(f.path);
		files += `<li>${to ? `<a href="${escape(to)}">${escape(f.name)}</a>` : escape(f.name)}</li>`;
	}
	return `<article${id ? ` id="${id}"` : ''}>
<h1 class="title">${escape(note.title)}</h1>
${about ? `<div class="about">${about}</div>` : ''}
<div${looks.length ? ` style="${escape(looks.join(';'))}"` : ''}>${text}</div>
${files ? `<div class="files"><strong>Files</strong><ul>${files}</ul></div>` : ''}
</article>
`;
}

/** The notes as a list of links, each with those under it. */
export function contents(notes: ExportedNote[], to: (n: ExportedNote) => string): string {
	let out = '';
	let place: string | null = null;
	let depth = -1;
	const down = (to: number) => {
		for (; depth > to; depth--) out += '</li></ul>';
	};
	for (const n of notes) {
		if (!n.depth && n.place !== place) {
			down(-1);
			place = n.place;
			if (place) out += `<h2>${escape(place)}</h2>`;
		}
		if (n.depth > depth) {
			out += '<ul>';
			depth++;
		} else {
			down(n.depth);
			out += '</li>';
		}
		out += `<li><a href="${escape(to(n))}">${escape(n.title)}</a>`;
	}
	down(-1);
	return `<nav aria-label="Notes">${out}</nav>`;
}

// What a page may do is said in it too: show pictures, and nothing else.
export const pageOf = (title: string, body: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' data: blob: file:; media-src 'self' file:; style-src 'unsafe-inline'">
<title>${escape(title)}</title>
<style>${PAGE_CSS}</style>
</head>
<body>
${body}</body>
</html>
`;
