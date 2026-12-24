// A drawing as a file to keep or give away: an SVG or a PNG that needs nothing but itself.
import type { DrawingHost } from './host';
import type { Shape } from './model';
import { drawingSvg } from './paint';
import { colorIn } from './svg/color';

/** The longest side of a PNG, and the most pixels, that every browser can make. */
const [MAX_SIDE, MAX_PIXELS] = [8192, 40_000_000];

/**
 * The drawing as an SVG, in colors that every app can read, and how many of its pictures could
 * not be had. Without a background it can be seen through.
 */
export function svgOf(
	host: DrawingHost,
	isSolid: boolean
): Promise<{ svg: string; missing: number }> {
	const shapes: Shape[] = host.shapes;
	return host.filePaint(shapes, (paint, background) => {
		const plain = (c: string) => colorIn(c) ?? c;
		const missing = new Set<string>();
		const image = (id: string) => {
			const found = paint.image(id);
			if (!found) missing.add(id);
			return found;
		};
		const svg = drawingSvg(
			shapes,
			{ ...paint, image, color: (token) => plain(paint.color(token)) },
			host.name,
			isSolid ? plain(background) : null
		);
		return { svg, missing: missing.size };
	});
}

async function pngOf(svg: string): Promise<Blob> {
	const img = new Image();
	// As data, which has no origin: not even a file of our own making gets the app's.
	img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
	await img.decode();
	const [w, h] = [img.naturalWidth || 1, img.naturalHeight || 1];
	const k = Math.min(2, MAX_SIDE / Math.max(w, h), Math.sqrt(MAX_PIXELS / (w * h)));
	const canvas = document.createElement('canvas');
	[canvas.width, canvas.height] = [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
	canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
	return new Promise((done, failed) =>
		canvas.toBlob((b) => (b ? done(b) : failed(new Error('no picture'))), 'image/png')
	);
}

/** Makes a file of the drawing and gives it to the person. */
export async function saveAs(host: DrawingHost, kind: 'svg' | 'png') {
	try {
		const { svg, missing } = await svgOf(host, kind === 'png');
		const file = kind === 'png' ? await pngOf(svg) : new Blob([svg], { type: 'image/svg+xml' });
		host.saveFile(fileName(host.name, kind), file);
		if (missing)
			host.fail(
				missing === 1
					? 'Saved without one of the pictures, which could not be read.'
					: `Saved without ${missing} of the pictures, which could not be read.`
			);
		else host.announce(`Saved as ${kind.toUpperCase()}`);
	} catch {
		host.fail('The file could not be made.');
	}
}

const fileName = (name: string, kind: 'svg' | 'png') =>
	`${name.replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'Drawing'}.${kind}`;
