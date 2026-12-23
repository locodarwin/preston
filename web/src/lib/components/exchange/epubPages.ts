// An EPUB's pages for its preview. Each is made into a document of its own for
// a frame that runs no scripts, and holds nothing that loads or leads anywhere:
// its pictures come out of the file, and its links go nowhere.
import { openZip } from '../../import/archive';

const MAX_FILE = 100 << 20;
const PACKAGE = 'EPUB/package.opf';
const XHTML = 'application/xhtml+xml';

export interface EpubPage {
	path: string;
	/** What the table of contents calls it, or '' for one it does not list. */
	name: string;
}

export interface Device {
	id: 'phone' | 'reader' | 'tablet';
	name: string;
	/** The screen and the room around the words on it, in CSS pixels. */
	width: number;
	height: number;
	margin: number;
	/** The size of the words. */
	size: number;
}

export const DEVICES: Device[] = [
	{ id: 'phone', name: 'Phone', width: 360, height: 640, margin: 24, size: 16 },
	{ id: 'reader', name: 'E-reader', width: 480, height: 680, margin: 40, size: 18 },
	{ id: 'tablet', name: 'Tablet', width: 744, height: 1000, margin: 72, size: 19 }
];

const ESCAPES: Record<string, string> = { '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' };
const escape = (s: string) => s.replace(/[&"<>]/g, (c) => ESCAPES[c]);

/** Everything but the words and pictures of a page is dropped. */
const DROPPED =
	'script, iframe, frame, object, embed, link, meta, base, form, input, button, video, audio, source, template';

export class EpubPages {
	readonly pages: EpubPage[];
	private urls = new Map<string, string>();

	private constructor(
		private files: Map<string, Uint8Array>,
		private css: string,
		names: Map<string, string>,
		spine: string[]
	) {
		this.pages = spine.map((path) => ({ path, name: names.get(path) ?? '' }));
	}

	static async open(bytes: Uint8Array): Promise<EpubPages> {
		const files = new Map<string, Uint8Array>();
		for (const f of openZip(bytes)) files.set(f.path, await f.read(MAX_FILE));
		const read = (path: string) => new TextDecoder().decode(files.get(path));
		const xml = (path: string) => new DOMParser().parseFromString(read(path), 'application/xml');
		const opf = xml(PACKAGE);
		const hrefs = new Map(
			[...opf.getElementsByTagName('item')].map((e) => [e.id, e.getAttribute('href') ?? ''])
		);
		const spine = [...opf.getElementsByTagName('itemref')]
			.map((e) => `EPUB/${hrefs.get(e.getAttribute('idref') ?? '')}`)
			.filter((path) => files.has(path));
		const names = new Map<string, string>();
		for (const a of xml('EPUB/nav.xhtml').querySelectorAll('#toc a')) {
			const path = `EPUB/${a.getAttribute('href')}`;
			if (!names.has(path)) names.set(path, a.textContent?.trim() ?? '');
		}
		return new EpubPages(files, read('EPUB/styles.css'), names, spine);
	}

	/** A picture in the file, for the frame to show. */
	private picture(from: string, src: string): string | null {
		const path = new URL(src, `http://epub/${from}`).pathname.slice(1);
		const had = this.urls.get(path);
		if (had) return had;
		const bytes = this.files.get(path);
		if (!bytes) return null;
		const type = /\.svg$/i.test(path) ? 'image/svg+xml' : '';
		const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
		this.urls.set(path, url);
		return url;
	}

	/** A page as the whole document of a frame, laid out in columns the size of a screen. */
	html(path: string, device: Device): string {
		const source = new DOMParser().parseFromString(
			new TextDecoder().decode(this.files.get(path)),
			XHTML
		);
		const { body } = source;
		if (!body) return '';
		for (const e of body.querySelectorAll(DROPPED)) e.remove();
		for (const e of body.querySelectorAll('*')) {
			for (const { name } of [...e.attributes])
				if (/^on/i.test(name) || /^(?:srcset|action|formaction|autofocus|ping)$/i.test(name))
					e.removeAttribute(name);
			const local = e.localName;
			for (const name of ['src', 'href', 'xlink:href']) {
				const at = e.getAttribute(name);
				if (at === null) continue;
				const url = name === 'src' && local === 'img' ? this.picture(path, at) : null;
				if (url) e.setAttribute(name, url);
				else e.removeAttribute(name);
			}
		}
		// Written out by an HTML document, so that it is HTML and not XML.
		const page = document.implementation.createHTMLDocument();
		for (const n of [...body.childNodes]) page.body.append(page.importNode(n, true));
		const root = source.documentElement;
		const { width, height, margin, size } = device;
		// Named by its path, so that no two pages are the same to the frame, which would not load again.
		return `<!doctype html><html data-page="${escape(path)}" lang="${escape(root.getAttribute('lang') ?? 'en')}" dir="${root.dir === 'rtl' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src blob:; style-src 'unsafe-inline'"><title>${escape(source.title)}</title><style>
${this.css.replace(/<\//g, '<\\/')}
html { height: 100%; overflow: hidden; background: #f7f4ed; color: #1d1b19; }
body { box-sizing: border-box; width: ${width}px; height: ${height}px; margin: 0; padding: ${margin}px; columns: ${width - 2 * margin}px auto; column-gap: ${2 * margin}px; column-fill: auto; font: ${size}px/1.55 Georgia, 'Source Serif 4', serif; overflow-wrap: break-word; }
img, svg { max-height: ${height - 2 * margin - 40}px !important; }
a { color: inherit; }
</style></head><body>${page.body.innerHTML}</body></html>`;
	}

	close() {
		for (const url of this.urls.values()) URL.revokeObjectURL(url);
		this.urls.clear();
		this.files.clear();
	}
}
