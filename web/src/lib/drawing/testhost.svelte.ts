// A drawing with no app around it, for tests: its rows are a list, and a write changes them as
// the app does, a field at a time.
import { SvelteMap } from 'svelte/reactivity';
import { keyBetween } from '../sync/sortkey';
import { restyled } from './history.svelte';
import type { DrawingHost, Edit } from './host';
import type { Shape } from './model';
import type { Paint } from './paint';
import { BLACK, WHITE } from './svg/color';
import { roughMeasure } from './text';

export const plainPaint: Paint = {
	color: (t) => 'var(--' + t + ')',
	measure: roughMeasure,
	font: 'Inter',
	image: (id) => `/file/${id}`
};

export class TestHost implements DrawingHost {
	name = 'Test';
	grid = true;
	snap = false;
	rows = new SvelteMap<string, { shape: Shape; gone: boolean }>();
	said: string[] = [];
	failed: string[] = [];
	writes = 0;
	#n = 0;

	constructor(shapes: Shape[] = []) {
		for (const shape of shapes) this.rows.set(shape.id, { shape, gone: false });
	}
	get shapes() {
		return [...this.rows.values()].filter((r) => !r.gone).map((r) => r.shape);
	}
	async write(edits: Edit[]) {
		this.writes++;
		for (const e of edits) {
			const row = this.rows.get(e.id);
			if (e.shape) this.rows.set(e.id, { shape: e.shape, gone: false });
			else if (!row) throw new Error(`no row ${e.id}`);
			else if (e.set) {
				const { style, ...rest } = e.set;
				const shape = { ...row.shape, ...rest };
				if (style) shape.style = restyled(row.shape.style, style);
				this.rows.set(e.id, { ...row, shape });
			} else this.rows.set(e.id, { ...row, gone: e.gone === true });
		}
	}
	setOption(option: 'grid' | 'snap', on: boolean) {
		this[option] = on;
	}
	newId = () => `n${String(++this.#n).padStart(3, '0')}`;
	keyBetween = keyBetween;
	paint = () => plainPaint;
	filePaint = async <T>(_: Shape[], use: (paint: Paint, background: string) => T) =>
		use({ ...plainPaint, color: () => BLACK }, WHITE);
	fonts = [];
	color = (t: string) => 'var(--' + t + ')';
	choosePicture = async () => null;
	pictureUrl = (id: string) => `/file/${id}`;
	addPictures = async (files: File[]): Promise<string[] | null> => files.map((_, i) => `pic${i}`);
	saveFile() {}
	lost = (words: string) => void this.failed.push(words);
	announce = (words: string) => void this.said.push(words);
	fail = (words: string) => void this.failed.push(words);
	typing = () => () => {};
}
