// The sum by which an Evernote note names its files. The browser has none of this kind, and
// it keeps nothing safe here: it only finds which file is meant.
const SHIFTS = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const SINES = Int32Array.from({ length: 64 }, (_, i) =>
	Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32)
);

export function md5(bytes: Uint8Array): string {
	const size = ((bytes.length + 8) >> 6) + 1;
	// Only the end is written anew: a file may be large.
	const whole = bytes.length >> 6;
	const tail = new Uint8Array((size - whole) * 64);
	tail.set(bytes.subarray(whole * 64));
	tail[bytes.length - whole * 64] = 0x80;
	const end = new DataView(tail.buffer);
	end.setUint32(tail.length - 8, (bytes.length * 8) >>> 0, true);
	end.setUint32(tail.length - 4, Math.floor(bytes.length / 2 ** 29), true);
	const state = Int32Array.of(0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476);
	const block = new Int32Array(16);
	const read = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	for (let n = 0; n < size; n++) {
		const [from, at] = n < whole ? [read, n * 64] : [end, (n - whole) * 64];
		for (let i = 0; i < 16; i++) block[i] = from.getInt32(at + i * 4, true);
		let [a, b, c, d] = state;
		for (let i = 0; i < 64; i++) {
			const round = i >> 4;
			const [f, g] =
				round === 0
					? [(b & c) | (~b & d), i]
					: round === 1
						? [(d & b) | (~d & c), (5 * i + 1) & 15]
						: round === 2
							? [b ^ c ^ d, (3 * i + 5) & 15]
							: [c ^ (b | ~d), (7 * i) & 15];
			const sum = (a + f + SINES[i] + block[g]) | 0;
			const by = SHIFTS[round * 4 + (i & 3)];
			[a, d, c, b] = [d, c, b, (b + ((sum << by) | (sum >>> (32 - by)))) | 0];
		}
		state[0] += a;
		state[1] += b;
		state[2] += c;
		state[3] += d;
	}
	return Array.from(new Uint8Array(state.buffer), (x) => x.toString(16).padStart(2, '0')).join('');
}
