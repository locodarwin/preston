// Writes a zip a part at a time, so only the part being written is in memory.
// Texts are compressed; pictures and files go in as they are. Past 4 GB or
// 65,535 parts it takes the longer form (Zip64), which every system's own
// tools read.
import type { Sink } from './sink';

const TABLE = new Uint32Array(256).map((_, n) => {
	for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
	return n;
});
/** CRC-32 over bytes that come in turns: start from 0, and give each answer to the next. */
export function crc32(bytes: Uint8Array, before = 0): number {
	let c = ~before;
	for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
	return ~c >>> 0;
}

const FULL = 0xffffffff;
/** Names are UTF-8. */
const UTF8 = 0x0800;

interface Part {
	name: Uint8Array;
	method: number;
	crc: number;
	size: number;
	unpacked: number;
	at: number;
}

/** Numbers one after another, each of so many bytes, the smallest part first. */
function fields(...list: [value: number, bytes: 2 | 4 | 8][]): Uint8Array {
	const out = new Uint8Array(list.reduce((n, [, b]) => n + b, 0));
	const view = new DataView(out.buffer);
	let at = 0;
	for (const [value, bytes] of list) {
		if (bytes === 2) view.setUint16(at, value, true);
		else if (bytes === 4) view.setUint32(at, value, true);
		else view.setBigUint64(at, BigInt(value), true);
		at += bytes;
	}
	return out;
}

async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
	const stream = new Blob([bytes as Uint8Array<ArrayBuffer>])
		.stream()
		.pipeThrough(new CompressionStream('deflate-raw'));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

export class ZipWriter {
	private parts: Part[] = [];
	private at = 0;
	private readonly time: number;
	private readonly day: number;

	/** `full` is where the longer form begins; only its test gives another. */
	constructor(
		private sink: Sink,
		date: Date,
		private full = FULL
	) {
		// A zip keeps years from 1980 to 2107, and seconds by twos.
		const year = Math.min(2107, Math.max(1980, date.getUTCFullYear()));
		this.day = ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate();
		this.time =
			(date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1);
	}

	private async put(bytes: Uint8Array) {
		this.at += bytes.length;
		await this.sink.write(bytes);
	}

	/** A text, compressed where that makes it smaller. */
	async text(path: string, text: string): Promise<void> {
		const plain = new TextEncoder().encode(text);
		const small = await deflate(plain);
		const packed = small.length < plain.length;
		await this.header(path, packed ? 8 : 0, crc32(plain), packed ? small.length : plain.length, {
			unpacked: plain.length
		});
		await this.put(packed ? small : plain);
	}

	/** A file as it is. It is read twice, a little at a time: its check goes before it. */
	async file(path: string, file: Blob): Promise<void> {
		let crc = 0;
		for await (const piece of piecesOf(file)) crc = crc32(piece, crc);
		await this.header(path, 0, crc, file.size, { unpacked: file.size });
		for await (const piece of piecesOf(file)) await this.put(piece);
	}

	private async header(
		path: string,
		method: number,
		crc: number,
		size: number,
		{ unpacked }: { unpacked: number }
	) {
		const name = new TextEncoder().encode(path);
		this.parts.push({ name, method, crc, size, unpacked, at: this.at });
		// No single part comes near 4 GB, so its own header never needs the longer form.
		if (unpacked >= FULL) throw new RangeError('A part of the file is too large.');
		await this.put(
			fields(
				[0x04034b50, 4],
				[20, 2],
				[UTF8, 2],
				[method, 2],
				[this.time, 2],
				[this.day, 2],
				[crc, 4],
				[size, 4],
				[unpacked, 4],
				[name.length, 2],
				[0, 2]
			)
		);
		await this.put(name);
	}

	/** The list of what is in it, which ends a zip. */
	async finish(): Promise<void> {
		const from = this.at;
		for (const p of this.parts) {
			const far = p.at >= this.full;
			await this.put(
				fields(
					[0x02014b50, 4],
					[far ? 45 : 20, 2],
					[far ? 45 : 20, 2],
					[UTF8, 2],
					[p.method, 2],
					[this.time, 2],
					[this.day, 2],
					[p.crc, 4],
					[p.size, 4],
					[p.unpacked, 4],
					[p.name.length, 2],
					[far ? 12 : 0, 2],
					[0, 2],
					[0, 2],
					[0, 2],
					[0, 4],
					[far ? FULL : p.at, 4]
				)
			);
			await this.put(p.name);
			if (far) await this.put(fields([1, 2], [8, 2], [p.at, 8]));
		}
		const end = this.at;
		const count = this.parts.length;
		const long = from >= this.full || end - from >= this.full || count >= 0xffff;
		if (long) {
			await this.put(
				fields(
					[0x06064b50, 4],
					[44, 8],
					[45, 2],
					[45, 2],
					[0, 4],
					[0, 4],
					[count, 8],
					[count, 8],
					[end - from, 8],
					[from, 8]
				)
			);
			await this.put(fields([0x07064b50, 4], [0, 4], [end, 8], [1, 4]));
		}
		await this.put(
			fields(
				[0x06054b50, 4],
				[0, 2],
				[0, 2],
				[long ? 0xffff : count, 2],
				[long ? 0xffff : count, 2],
				[long ? FULL : end - from, 4],
				[long ? FULL : from, 4],
				[0, 2]
			)
		);
	}
}

const PIECE = 1 << 20;
async function* piecesOf(file: Blob): AsyncGenerator<Uint8Array> {
	for (let at = 0; at < file.size; at += PIECE)
		yield new Uint8Array(await file.slice(at, at + PIECE).arrayBuffer());
}
