// How wide text is, as the browser lays it out.
import type { Font } from './model';
import type { Measure } from './text';

let canvas: CanvasRenderingContext2D | null | undefined;

/** Measures text in a font, or in one of the others it is given. */
export function measurer(font: string, fonts: Partial<Record<Font, string>> = {}): Measure {
	canvas ??=
		typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
	const cache = new Map<string, number>();
	return (text, size, bold, own) => {
		const key = `${size}|${bold ? 1 : 0}|${own ?? ''}|${text}`;
		const hit = cache.get(key);
		if (hit !== undefined) return hit;
		let w = text.length * size * 0.55;
		if (canvas) {
			canvas.font = `${bold ? 600 : 400} ${size}px ${(own && fonts[own]) || font}`;
			w = canvas.measureText(text).width;
		}
		if (cache.size > 5000) cache.clear();
		cache.set(key, w);
		return w;
	};
}
