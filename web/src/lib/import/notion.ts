// Notion's export, as Markdown or HTML: a folder where each name ends with the page's ID, and
// each database is a .csv file beside a folder with its pages.
import type { SourceFile } from './archive';
import type { Pace } from './common';
import { escapeHtml, addressOf, Folder, type Source } from './folder';

const ID = /[ -][0-9a-f]{32}(?=(?:_all)?(?:\.\w+)?$)/;
const NOTE = /[ -][0-9a-f]{32}(?:_all)?\.(?:md|html|csv)$/;
export const isNotion = (files: SourceFile[]) => files.some((f) => NOTE.test(f.path));

/** The cells of a .csv file. */
export function cells(source: string): string[][] {
	const rows: string[][] = [[]];
	const part = /(?:"((?:[^"]|"")*)"|([^,\r\n]*))(,|\r?\n|$)/gy;
	const s = source.replace(/^\ufeff/, '');
	for (let m = part.exec(s); m && rows.length < 5000; m = part.exec(s)) {
		rows.at(-1)!.push(m[1] !== undefined ? m[1].replace(/""/g, '"') : m[2]);
		if (m[3] === ',') continue;
		if (part.lastIndex >= s.length) break;
		rows.push([]);
	}
	return rows.filter((r) => r.some(Boolean));
}

/** "Status: Done" under a page's title, which is how a database's fields are written. */
const FIELD = /^([\p{L}\p{N}][^:\n]{0,60}): (.*)$/u;

export async function readNotion(files: SourceFile[], name: string, pace: Pace): Promise<Source> {
	const out = new Folder();
	const paths = new Set(files.map((f) => f.path));
	for (const [i, f] of files.entries()) {
		await pace.step(i / files.length);
		const title = f.path
			.split('/')
			.pop()!
			.replace(ID, '')
			.replace(/(?:_all)?\.\w+$/, '');
		if (/\.csv$/i.test(f.path) && ID.test(f.path)) {
			// The one with all rows, where there are two.
			if (!/_all\.csv$/.test(f.path) && paths.has(f.path.replace(/\.csv$/, '_all.csv'))) continue;
			const rows = cells(new TextDecoder().decode(await f.read(20 << 20)));
			const dir = f.path.replace(/(?:_all)?\.csv$/, '');
			const pages = new Map<string, SourceFile>();
			for (const x of files)
				if (x.path.startsWith(`${dir}/`))
					pages.set(
						x.path
							.slice(dir.length + 1)
							.replace(ID, '')
							.replace(/\.\w+$/, ''),
						x
					);
			const row = (r: string[], tag: string) =>
				`<tr>${r
					.map((c, k) => {
						const page = tag === 'td' && k === 0 ? pages.get(c) : undefined;
						const said = escapeHtml(c);
						return `<${tag}>${page ? `<a href="${addressOf(page.path)}">${said}</a>` : said}</${tag}>`;
					})
					.join('')}</tr>`;
			const path = `${dir}.html`;
			out.add(
				path,
				rows.length
					? `<table>${row(rows[0], 'th')}${rows
							.slice(1)
							.map((r) => row(r, 'td'))
							.join('')}</table>`
					: ''
			);
			out.about.set(path, { title });
			continue;
		}
		if (/\.md$/i.test(f.path)) {
			const lines = new TextDecoder().decode(await f.read(30 << 20)).split('\n');
			const front: string[] = [];
			if (/^# /.test(lines[0] ?? '') && !lines[1]?.trim()) {
				let end = 2;
				while (FIELD.test(lines[end] ?? '')) end++;
				if (!lines[end]?.trim() || end >= lines.length)
					for (const l of lines.splice(2, end - 2)) {
						const [, key, value] = FIELD.exec(l)!;
						front.push(`${key.replace(/[^\p{L}\p{N}_ .-]/gu, ' ')}: ${JSON.stringify(value)}`);
					}
			}
			const own = /^# (.*)$/.exec(lines[0] ?? '')?.[1].trim();
			out.add(
				f.path,
				`${front.length ? `---\n${front.join('\n')}\n---\n` : ''}${lines.join('\n')}`
			);
			out.about.set(f.path, { title: own || title });
			continue;
		}
		out.files.push(f);
		if (/\.html$/i.test(f.path)) out.about.set(f.path, { title });
	}
	return { name, files: out.files, about: out.about, named: true, notices: out.notices };
}
