// How a drawing is painted: live in the page and the editor, in the
// theme's colors through its tokens, and as the picture saved with the
// note for other apps and exports, in the Standard light theme's colors
// written out. Loaded only with a drawing.
import { rightNow } from './sync/deviceClock';
import { DRAWING_TOKENS, drawingSvg, measurer, type Paint, type Shape } from './drawing';
import { PictureCleaner } from './drawing/svg/away';
import { resolveTokens } from './theme/resolve';
import { colorCss, tokenVar } from './theme/css';
import { FONTS } from './theme/document';
import { attachmentOf as fileOf, ownPicture } from './attachmentUrl';
import { fileUrl, uploadFile } from './uploads';
import { engine } from './sync/engine.svelte';

/** The fonts words can be in besides the note's own. */
export const DRAWING_FONTS = {
	sans: FONTS.inter,
	serif: FONTS['source-serif'],
	mono: FONTS['jetbrains-mono']
};

/** The paint for a drawing shown in the app, in the theme's own colors. */
export function livePaint(ws: string, font: string): Paint {
	return {
		color: tokenVar,
		measure: measurer(font, DRAWING_FONTS),
		font,
		fonts: DRAWING_FONTS,
		image: (id) => fileUrl(ws, id)
	};
}

/** An element carrying the Standard light theme, for reading its values. */
function standardProbe(): HTMLElement {
	const el = document.createElement('div');
	el.dataset.theme = 'standard';
	el.dataset.scheme = 'light';
	el.dataset.density = 'comfortable';
	el.dataset.fontSize = 'm';
	el.setAttribute('aria-hidden', 'true');
	el.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;';
	document.body.append(el);
	return el;
}

async function asDataUrl(
	url: string,
	most: number,
	cleaner: PictureCleaner
): Promise<string | null> {
	try {
		// What the device holds first: the server gives no picture of a note that has gone.
		const held =
			typeof caches === 'undefined' ? undefined : await caches.match(url, { ignoreVary: true });
		const res = held ?? (await fetch(url));
		if (!res.ok) return null;
		let blob = await res.blob();
		if (blob.size > most) return null;
		if (blob.type.startsWith('image/svg')) {
			// Someone else's file, perhaps: written anew without what runs or loads.
			const clean = await cleaner.clean(blob);
			if (clean === null) return null;
			blob = new Blob([clean], { type: 'image/svg+xml' });
		} else if (!/^image\/(png|jpeg|gif|webp)$/.test(blob.type)) return null;
		return await new Promise((done) => {
			const reader = new FileReader();
			reader.onload = () => done(typeof reader.result === 'string' ? reader.result : null);
			reader.onerror = () => done(null);
			reader.readAsDataURL(blob);
		});
	} catch {
		return null;
	}
}

/**
 * Draws with the paint of a file of its own: the Standard light theme's colors written out, and
 * the pictures in it as data, so it shows the same anywhere. One of more than `most` bytes is
 * left out: the note's own picture of a drawing stays small.
 */
export async function withFilePaint<T>(
	ws: string,
	shapes: Shape[],
	use: (paint: Paint, background: string) => T,
	most = 2 * 1024 * 1024
): Promise<T> {
	const probe = standardProbe();
	const cleaner = new PictureCleaner();
	try {
		const colors = resolveTokens(probe, DRAWING_TOKENS);
		const font = getComputedStyle(probe).getPropertyValue('--font-note').trim() || 'sans-serif';
		const images = new Map<string, string>();
		for (const s of shapes)
			if (s.kind === 'image' && s.imageId && !images.has(s.imageId)) {
				const data = await asDataUrl(fileUrl(ws, s.imageId), most, cleaner);
				if (data) images.set(s.imageId, data);
			}
		const color = (token: string) => {
			const c = colors.get(token);
			return c && typeof c === 'object' ? colorCss(c.lch, c.alpha) : 'currentColor';
		};
		const paint: Paint = {
			color,
			measure: measurer(font, DRAWING_FONTS),
			font,
			fonts: DRAWING_FONTS,
			image: (id) => images.get(id) ?? null
		};
		return use(paint, color('surface-0'));
	} finally {
		probe.remove();
		cleaner.close();
	}
}

/** The picture of a drawing saved with the note: an SVG file of its own. */
export const pictureOf = (ws: string, shapes: Shape[], title: string): Promise<string> =>
	withFilePaint(ws, shapes, (paint, background) => drawingSvg(shapes, paint, title, background));

/** The note file a picture's address names, if it is one: this Preston's address alone. */
export function attachmentOf(src: string): string | null {
	return fileOf(src)?.id ?? null;
}

/**
 * Saves a new picture of a drawing when it differs from the one the note
 * has, and takes the old one out of the note's files when it is one of them
 * (ownPicture). The new picture's
 * address, or null when nothing changed or it could not be saved (offline:
 * the next time the drawing is edited tries again).
 */
export async function refreshPicture(
	ws: string,
	noteId: string,
	shapes: Shape[],
	name: string,
	src: string
): Promise<string | null> {
	const svg = await pictureOf(ws, shapes, name);
	const old = ownPicture(
		ws,
		noteId,
		src,
		(id) => engine.replica(ws)?.get('note_attachment', id)?.values
	);
	if (old) {
		try {
			const res = await fetch(src);
			if (res.ok && (await res.text()) === svg) return null;
		} catch {
			return null;
		}
	}
	const file = new File(
		[svg],
		`${name.replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'Drawing'}.svg`,
		{
			type: 'image/svg+xml'
		}
	);
	let id: string;
	try {
		id = await uploadFile(ws, noteId, file);
	} catch {
		return null;
	}
	if (old && old !== id)
		void engine.mutate(ws, 'note_attachment', old, { deleted_at: rightNow() }, { undoable: false });
	return fileUrl(ws, id);
}
