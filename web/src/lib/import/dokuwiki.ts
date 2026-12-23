// A DokuWiki wiki as pages of a bible. It comes as a list of pages and media
// files, so a zip of the wiki's data folder (readDokuWikiZip) and its API give
// the same thing. Namespaces become pages with others under them.
import type { ImportedPages } from '../book/types';
import { openZip, type SourceFile } from './archive';
import {
	cleanText,
	Files,
	ImportError,
	judgeFile,
	MAX_FILE,
	MAX_TITLE,
	Notices,
	Pace,
	type ImportOptions
} from './common';
import type { DetailedPage, DetailedPages, ImportedTemplate, PageDetails } from './details';
import { isTemplate, redirectOf, takeEntries, withoutBlanks } from './dokuwikiData';
import { absolute, cleanId, lastOf, namespaceOf, WikiIndex } from './dokuwikiNames';
import { readDokuWikiPage } from './dokuwikiPage';
import { decodeText } from './encoding';
import { docOf, heading, paragraph, plain, text } from './nodes';

export interface DokuWikiPage {
	/** Its ID: "namespace:page". */
	path: string;
	text: string;
}

export interface DokuWikiMedia {
	/** Its ID: "namespace:picture.png". */
	path: string;
	/** Reads the file; only called for media that a page uses. */
	read: () => Promise<Uint8Array>;
}

export interface DokuWikiSource {
	pages: DokuWikiPage[];
	media: DokuWikiMedia[];
	/** What new pages of a namespace start from: _template in it. */
	templates?: DokuWikiPage[];
	notices?: ImportedPages['notices'];
}

export interface DokuWikiOptions extends ImportOptions {
	/** What the wiki calls a namespace's first page (its `start` setting). */
	start?: string;
	/** Bring DokuWiki's own help pages too, which every wiki comes with. */
	helpPages?: boolean;
}

const MAX_PAGES = 20_000;
const MAX_NAMESPACES = 30;
/** The most a page may hold, and all of them together. */
const MAX_PAGE = 4_000_000;
const MAX_TEXT = 200_000_000;
/** The most the pictures and files brought along may come to. */
const MAX_MEDIA = 1 << 30;

/** The pages every DokuWiki comes with, and how each begins when nobody changed it. */
const HELP: Record<string, RegExp> = {
	'wiki:syntax': /^\s*=+ Formatting Syntax =+/,
	'wiki:dokuwiki': /^\s*=+ DokuWiki =+/,
	'wiki:welcome': /^\s*=+ Welcome to your new DokuWiki =+/,
	'playground:playground': /^\s*=+ PlayGround =+/
};

/** DokuWiki writes page names into file names as in an address. */
function fileId(path: string): string {
	return path
		.split('/')
		.map((p) => {
			try {
				return decodeURIComponent(p);
			} catch {
				return p;
			}
		})
		.join(':');
}

/** Where a zip's pages and media are: a data folder, or folders of those names. */
function places(files: SourceFile[]): { pages: string; media: string } | null {
	const roots = new Set<string>();
	for (const f of files) {
		if (!/\.txt$/i.test(f.path)) continue;
		for (const m of `/${f.path}`.matchAll(/\/pages(?=\/)/g)) roots.add(f.path.slice(0, m.index));
	}
	// The wiki's own is the one nearest the top, and in a data folder if there is one.
	const best = [...roots].sort(
		(a, b) =>
			Number(/(?:^|\/)data\/?$/.test(b)) - Number(/(?:^|\/)data\/?$/.test(a)) || a.length - b.length
	)[0];
	return best === undefined ? null : { pages: `${best}pages/`, media: `${best}media/` };
}

/** The pages and media in a zip of a DokuWiki's data folder. */
export async function readDokuWikiZip(
	bytes: Uint8Array,
	options: ImportOptions = {}
): Promise<DokuWikiSource> {
	return readDokuWikiFiles(openZip(bytes), options);
}

/** The pages and media in a DokuWiki's data folder, from a zip or a picked folder. */
export async function readDokuWikiFiles(
	files: SourceFile[],
	options: ImportOptions = {}
): Promise<DokuWikiSource> {
	const pace = new Pace(options);
	const notices = new Notices();
	const at = places(files);
	const pages: DokuWikiPage[] = [];
	const media: DokuWikiMedia[] = [];
	const texts: { id: string; file: SourceFile }[] = [];
	for (const file of files) {
		const { path } = file;
		const within = at ? path.startsWith(at.pages) : /\.txt$/i.test(path);
		if (within) {
			if (!/\.txt$/i.test(path)) continue;
			const id = fileId(path.slice(at?.pages.length ?? 0, -4));
			texts.push({ id, file });
		} else if (!at || path.startsWith(at.media))
			media.push({
				path: fileId(path.slice(at?.media.length ?? 0)),
				read: () => file.read(MAX_FILE + 1)
			});
	}
	if (!texts.some((t) => !isTemplate(t.id)))
		throw new ImportError('No DokuWiki pages were found in that file.');
	if (texts.length > MAX_PAGES)
		throw new ImportError('That wiki has more pages than an import takes.');
	const templates: DokuWikiPage[] = [];
	let read = 0;
	for (const [i, { id, file }] of texts.entries()) {
		await pace.step(i / texts.length);
		const b = await file.read(MAX_TEXT - read);
		read += b.length;
		(isTemplate(id) ? templates : pages).push({ path: id, text: decodeText(b) });
	}
	pace.done();
	return { pages, media, templates, notices: notices.list() };
}

/** A name in a path as words: "low_harbor" is "Low harbor". */
function nameOf(id: string): string {
	const s = lastOf(id).replace(/_/g, ' ').trim();
	return s ? s[0].toUpperCase() + s.slice(1) : id;
}

export async function importDokuWiki(
	source: DokuWikiSource,
	options: DokuWikiOptions = {}
): Promise<DetailedPages> {
	const pace = new Pace(options);
	const notices = new Notices();
	for (const n of source.notices ?? []) notices.add(n.kind, n.where, n.message, n.count);
	const start = cleanId(options.start ?? 'start') || 'start';
	if (source.pages.length > MAX_PAGES)
		throw new ImportError('That wiki has more pages than an import takes.');

	const texts = new Map<string, string>();
	let size = 0;
	for (const p of source.pages) {
		const path = p.path.replace(/^:+|:+$/g, '');
		if (!path || texts.has(path)) continue;
		if (path.length > 1000 || path.split(':').length > MAX_NAMESPACES)
			throw new ImportError('That wiki has namespaces nested deeper than an import takes.');
		if (!options.helpPages && HELP[path]?.test(p.text)) {
			notices.add('left-out', path, "DokuWiki's own help pages were left out.");
			continue;
		}
		// A page that was emptied is one that was deleted.
		if (!p.text.trim()) continue;
		size += p.text.length;
		if (p.text.length > MAX_PAGE || size > MAX_TEXT)
			throw new ImportError(`The page ${path} is larger than an import takes.`);
		texts.set(path, p.text);
	}

	// Every namespace has a page the others are under, made where nobody wrote one.
	const parents = new Map<string, string>();
	const written = new WikiIndex(texts.keys(), start);
	const made: string[] = [];
	for (const path of texts.keys())
		for (let ns = namespaceOf(path); ns && !parents.has(ns); ns = namespaceOf(ns)) {
			const page = written.namespacePage(ns);
			if (!page) made.push(`${ns}:${start}`);
			parents.set(ns, page ?? `${ns}:${start}`);
		}
	const index = new WikiIndex([...texts.keys(), ...made], start);
	const parentOf = (path: string): string | null => {
		// A namespace's own page is under the namespace around it.
		for (let ns = namespaceOf(path); ns; ns = namespaceOf(ns)) {
			const page = parents.get(ns);
			if (page && page !== path) return page;
		}
		return null;
	};

	// A page that only leads to another is another name of that one.
	const leads = new Map<string, string>();
	for (const [path, words] of texts) {
		const raw = redirectOf(words);
		const to = raw && index.link(raw, path);
		if (to && to.exists && texts.has(to.path)) leads.set(path, to.path);
	}
	const heads = new Set(parents.values());
	const details = new Map<string, PageDetails>();
	const about = (path: string) => {
		let d = details.get(path);
		if (!d) details.set(path, (d = { aliases: [], template: '', fields: [] }));
		return d;
	};
	const moved = new Map<string, string>();
	for (const path of leads.keys()) {
		const seen = new Set([path]);
		let to = leads.get(path)!;
		for (; leads.has(to) && !heads.has(to) && !seen.has(to); to = leads.get(to)!) seen.add(to);
		// One that others are under stays, and so does one of a ring.
		if (heads.has(path) || seen.has(to)) continue;
		moved.set(path, to);
		about(to).aliases.push(cleanText(nameOf(path)));
	}
	for (const path of moved.keys()) texts.delete(path);
	const leadTo = (raw: string, from: string) => {
		const to = index.link(raw, from);
		return to && { ...to, path: moved.get(to.path) ?? to.path };
	};

	const media = await readMedia(source, texts, notices, pace.part(0, 0.4));
	const files = new Files();
	const planned = new Set<string>();
	const pages: DetailedPage[] = [];
	const convert = pace.part(0.4, 1);
	let done = 0;
	for (const [path, words] of texts) {
		await convert.step(done++ / texts.size);
		const { text: prose, entries } = takeEntries(words);
		for (const e of entries) {
			const d = about(path);
			d.template ||= cleanText(e.kind).slice(0, MAX_TITLE);
			for (const { page, name, value } of e.fields) {
				const to = page ? leadTo(value, path) : null;
				d.fields.push({
					name: cleanText(name),
					value: cleanText(value),
					...(to?.exists ? { link: to.path } : {})
				});
			}
		}
		const { title, body } = readDokuWikiPage(prose, {
			path,
			notices,
			link: (raw) => {
				const to = leadTo(raw, path);
				if (!to) return null;
				if (!to.exists) planned.add(to.path);
				return `import-page:${to.path}`;
			},
			media: (raw) => {
				const found = media.get(cleanId(absolute(raw, path)));
				if (!found || 'problem' in found) return found ?? null;
				const name = lastOf(found.path);
				return { file: files.add(found.path, name, found.bytes, found.mime), image: found.image };
			}
		});
		let shown = title ?? '';
		if (!shown) {
			// A start page nobody titled goes by its namespace's name.
			const ns = namespaceOf(path);
			shown = nameOf(lastOf(path) === start && ns ? ns : path);
		}
		let content = body;
		if (shown.length > MAX_TITLE) {
			notices.add('changed', path, 'A long title was cut short, and is whole in the page.');
			if (plain(body.content![0]).trim() !== shown)
				content = docOf([heading(1, [text(shown)]), ...(body.content ?? [])]);
			shown = `${shown.slice(0, MAX_TITLE - 1).trimEnd()}\u2026`;
		}
		const said = details.get(path);
		pages.push({
			path,
			parent: parentOf(path),
			title: shown,
			body: content,
			...(said ? { details: said } : {})
		});
	}
	for (const path of made)
		pages.push({
			path,
			parent: parentOf(path),
			title: cleanText(nameOf(namespaceOf(path))).slice(0, MAX_TITLE),
			body: docOf([paragraph()])
		});
	const unused = source.media.length - files.list.length;
	if (unused > 0)
		notices.add(
			'left-out',
			'',
			'Files that no page uses or that could not be kept were left out.',
			unused
		);
	// A template keeps its headings and words. Its pictures and links are the wiki's.
	const templates: ImportedTemplate[] = [];
	const quiet = new Notices();
	for (const t of source.templates ?? []) {
		const { title, body } = readDokuWikiPage(withoutBlanks(t.text.slice(0, MAX_PAGE)), {
			path: t.path,
			notices: quiet,
			link: () => null,
			media: () => null
		});
		if (!body.content?.some((n) => plain(n).trim())) continue;
		const ns = namespaceOf(t.path);
		const name = ns ? nameOf(ns) : (title ?? 'Wiki page');
		templates.push({ name: cleanText(name).slice(0, MAX_TITLE), body });
	}
	pace.done();
	return {
		...(templates.length ? { templates } : {}),
		pages: inOrder(pages, start),
		files: files.list,
		planned: [...planned].sort(),
		notices: notices.list()
	};
}

type Media =
	{ path: string; bytes: Uint8Array; mime: string; image: boolean } | { problem: string };

/** The media that pages name, read and judged. */
async function readMedia(
	source: DokuWikiSource,
	texts: Map<string, string>,
	notices: Notices,
	pace: Pace
): Promise<Map<string, Media>> {
	const used = new Set<string>();
	for (const [path, words] of texts) {
		await pace.step(0);
		for (const m of words.matchAll(/(?:\{\{|\b(?:image|img)=")([^{}|"]{1,2000})/g)) {
			const raw = m[1].trim().replace(/\?[^?]*$/, '');
			if (raw) used.add(cleanId(absolute(raw, path)));
		}
	}
	const out = new Map<string, Media>();
	let total = 0;
	const wanted = source.media.filter((m) => used.has(cleanId(m.path)));
	for (const [i, m] of wanted.entries()) {
		await pace.step(i / wanted.length);
		const id = cleanId(m.path);
		if (out.has(id)) continue;
		let bytes: Uint8Array;
		try {
			bytes = await m.read();
		} catch (err) {
			if (!(err instanceof ImportError)) throw err;
			out.set(id, { problem: 'could not be read, so it was left out' });
			continue;
		}
		total += bytes.length;
		if (total > MAX_MEDIA)
			throw new ImportError("That wiki's files are larger than an import takes.");
		const judged = judgeFile(bytes, m.path);
		out.set(
			id,
			judged.problem !== undefined
				? { problem: judged.problem }
				: { path: m.path, bytes, ...judged }
		);
	}
	return out;
}

/** Each page after the one it is under: start pages first, then by name. */
function inOrder(pages: DetailedPage[], start: string): DetailedPage[] {
	const under = new Map<string | null, DetailedPage[]>();
	for (const p of pages) {
		const list = under.get(p.parent);
		if (list) list.push(p);
		else under.set(p.parent, [p]);
	}
	const names = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
	const out: DetailedPage[] = [];
	const add = (parent: string | null) => {
		const list = under.get(parent) ?? [];
		under.delete(parent);
		list.sort(
			(a, b) =>
				Number(b.path === start) - Number(a.path === start) || names.compare(a.title, b.title)
		);
		for (const p of list) {
			out.push(p);
			add(p.path);
		}
	};
	add(null);
	return out;
}
