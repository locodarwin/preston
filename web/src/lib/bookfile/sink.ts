// Where a large file is put together: on the device's disk where the browser
// has a place for that, so that a library of many books never has to fit in
// memory. Elsewhere it is kept as pieces, which most browsers move to disk by
// themselves.
import { onSignOut } from '../forgetting';

export interface Sink {
	write(bytes: Uint8Array): Promise<void>;
	/** The whole file. Nothing is written after this. */
	finish(mime: string): Promise<Blob>;
	/** Lets go of what was written, finished or not. */
	drop(): Promise<void>;
}

const FOLDER = 'book-files';
/** How much is gathered before it is written, in bytes. */
const PIECE = 4 << 20;

/** Gathers small writes into pieces for `put`. */
class Gathered {
	private waiting: Uint8Array[] = [];
	private size = 0;
	constructor(private put: (piece: Uint8Array) => Promise<void>) {}

	async write(bytes: Uint8Array) {
		this.waiting.push(bytes);
		this.size += bytes.length;
		if (this.size >= PIECE) await this.flush();
	}
	async flush() {
		if (!this.size) return;
		const piece = new Uint8Array(this.size);
		let at = 0;
		for (const b of this.waiting) {
			piece.set(b, at);
			at += b.length;
		}
		this.waiting = [];
		this.size = 0;
		await this.put(piece);
	}
}

export function piecesSink(): Sink {
	let pieces: Blob[] = [];
	const gathered = new Gathered(async (p) => {
		pieces.push(new Blob([p as Uint8Array<ArrayBuffer>]));
	});
	return {
		write: (b) => gathered.write(b),
		async finish(type) {
			await gathered.flush();
			return new Blob(pieces, { type });
		},
		async drop() {
			pieces = [];
		}
	};
}

async function diskSink(): Promise<Sink> {
	const root = await navigator.storage.getDirectory();
	const folder = await root.getDirectoryHandle(FOLDER, { create: true });
	const name = crypto.getRandomValues(new Uint32Array(3)).join('-');
	const handle = await folder.getFileHandle(name, { create: true });
	const out = await handle.createWritable();
	const gathered = new Gathered((p) => out.write(p as Uint8Array<ArrayBuffer>));
	let open = true;
	return {
		write: (b) => gathered.write(b),
		async finish(type) {
			await gathered.flush();
			await out.close();
			open = false;
			const file = await handle.getFile();
			// The same bytes under the right type, still on disk.
			return file.slice(0, file.size, type);
		},
		async drop() {
			if (open) await out.abort().catch(() => {});
			open = false;
			await folder.removeEntry(name).catch(() => {});
		}
	};
}

/** On disk where that works, and in pieces where it does not. */
export async function openSink(): Promise<Sink> {
	try {
		// Over plain HTTP there is none.
		if (typeof navigator !== 'undefined' && 'storage' in navigator) return await diskSink();
	} catch (err) {
		// A private window, or no room given: in pieces, then.
		console.warn('Preston: a file could not be made on disk:', err);
	}
	return piecesSink();
}

/** Deletes what earlier exports left on disk: a tab closed partway leaves its file. */
export async function clearSinks(): Promise<void> {
	try {
		const root = await navigator.storage.getDirectory();
		await root.removeEntry(FOLDER, { recursive: true });
	} catch {
		// Nothing was there, or there is no such place.
	}
}
onSignOut(() => void clearSinks());
