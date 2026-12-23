// What an export carries through its work: the notices it gathers, how far
// along it is, and whether it has been called off.
import type { Notice } from '../book/types';

export interface JobOptions {
	/** Calls the export off: it throws the signal's reason. */
	signal?: AbortSignal;
	/** How far along it is, from 0 to 1. */
	onProgress?: (done: number) => void;
	/** The date the files say they were made. The same book, options and date give the same bytes. */
	date?: Date;
}

export interface ExportResult {
	/** A safe file name, with its extension. */
	name: string;
	mime: string;
	bytes: Uint8Array;
	notices: Notice[];
}

/** An export that has nothing to write. */
export class ExportError extends Error {}

/** Notices, each said once with how many times it happened. */
export class Notices {
	private byKey = new Map<string, Notice>();

	add(kind: Notice['kind'], where: string, message: string, count = 1) {
		const key = JSON.stringify([kind, where, message]);
		const same = this.byKey.get(key);
		if (same) same.count += count;
		else this.byKey.set(key, { kind, where, message, count });
	}

	list(): Notice[] {
		return [...this.byKey.values()];
	}
}

// How long to work before letting the page draw and take a cancel.
const SLICE = 24;

export class Job {
	readonly notices = new Notices();
	readonly date: Date;
	private rested = performance.now();
	private done = 0;

	constructor(private options: JobOptions) {
		const date = options.date ?? new Date();
		this.date = Number.isFinite(date.getTime()) ? date : new Date(0);
		this.check();
	}

	check() {
		this.options.signal?.throwIfAborted();
	}

	/** Says how far along the work is, and rests when it has gone on a while. */
	async step(done: number): Promise<void> {
		this.check();
		if (done > this.done) {
			this.done = Math.min(1, done);
			this.options.onProgress?.(this.done);
		}
		if (performance.now() - this.rested < SLICE) return;
		await new Promise((resolve) => setTimeout(resolve));
		this.rested = performance.now();
		this.check();
	}
}
