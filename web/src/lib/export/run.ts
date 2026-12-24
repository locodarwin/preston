// Makes a file of an export without holding the page up. The page draws what a worker can't:
// diagrams, and pictures as Word can show them. Loaded when one is asked for.
import { Helper, type HelperOptions } from '../import/helper';
import { sniffImage } from '../import/common';
import type { Format } from './files';
import { ExportError, type Made, type Picture, type Question } from './job';

const start = () =>
	new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'export' });

/** The longest side of a picture that is drawn again, in pixels. */
const LONGEST = 2000;

async function drawn(bytes: Uint8Array): Promise<Picture | null> {
	const mime = sniffImage(bytes) || 'image/avif';
	const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
	try {
		const img = new Image();
		img.src = url;
		await img.decode();
		const [width, height] = [img.naturalWidth || 600, img.naturalHeight || 400];
		if (mime === 'image/png' || mime === 'image/gif') return { mime, bytes, width, height };
		// A photo's turn is in its data, which not every program goes by; drawn again it is as it shows.
		const isSharp = mime === 'image/svg+xml';
		const scale = Math.min(isSharp ? 2 : 1, LONGEST / Math.max(width, height));
		const canvas = document.createElement('canvas');
		canvas.width = Math.max(1, Math.round(width * scale));
		canvas.height = Math.max(1, Math.round(height * scale));
		canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
		const as = mime === 'image/jpeg' ? mime : 'image/png';
		const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, as, 0.9));
		if (!blob) return null;
		return { mime: as, bytes: new Uint8Array(await blob.arrayBuffer()), width, height };
	} catch {
		return null;
	} finally {
		URL.revokeObjectURL(url);
	}
}

async function answer(q: Question): Promise<unknown> {
	if (q.ask === 'markdown') return (await import('../docs/markdownBody')).readMarkdown(q.source);
	if (q.ask === 'diagram')
		return (await import('../docs/mermaid')).draw(q.source, 'sans-serif').then((d) => d.svg);
	return drawn(q.bytes);
}

export async function runExport(
	zip: Uint8Array,
	format: Format,
	{ signal, onProgress }: { signal: AbortSignal; onProgress: (done: number) => void },
	parts: Partial<Pick<HelperOptions, 'start' | 'inPage'>> = {}
): Promise<Made> {
	const helper = new Helper({
		start,
		inPage: async () => (await import('./answer')).answerExports,
		error: ExportError,
		sorry: 'The export could not be finished. Try again.',
		...parts
	});
	try {
		return await helper.ask<Made>(
			'make',
			{ zip, format },
			{ signal, onProgress, answer: (q) => answer(q as Question) }
		);
	} finally {
		helper.close();
	}
}

/** Has the browser print a page, or save it as a PDF, which every one of them can. */
export async function printPage(html: string): Promise<void> {
	const frame = document.createElement('iframe');
	frame.title = 'What is printed';
	// Nothing in it may run; only this page asks it to print.
	frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
	frame.style.cssText = 'position:fixed;left:-10000px;width:800px;height:1000px;border:0';
	frame.srcdoc = html;
	const isThere = new Promise((ok) => frame.addEventListener('load', ok, { once: true }));
	document.body.append(frame);
	await isThere;
	const page = frame.contentWindow!;
	await Promise.all([...page.document.images].map((i) => i.decode().catch(() => {})));
	page.addEventListener('afterprint', () => setTimeout(() => frame.remove(), 5000), { once: true });
	page.focus();
	page.print();
	// Where nothing says that it is over, it goes with the next one, or after a while.
	setTimeout(() => frame.remove(), 10 * 60_000);
}
