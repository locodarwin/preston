// Reading text files of unknown encoding: UTF-8 and UTF-16, with or without a
// byte order mark, and Windows-1252, which older Windows programs write.

export type Encoding = 'utf-8' | 'utf-16le' | 'utf-16be' | 'windows-1252';

// The characters Windows-1252 has where Latin-1 has controls. Read by hand,
// since some runtimes read the encoding as Latin-1.
const CP1252 =
	'\u20ac\ufffd\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\ufffd\u017d\ufffd' +
	'\ufffd\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\ufffd\u017e\u0178';

function windows1252(b: Uint8Array): string {
	const parts: string[] = [];
	for (let i = 0; i < b.length; i += 8192)
		parts.push(
			Array.from(b.subarray(i, i + 8192), (c) =>
				c >= 0x80 && c < 0xa0 ? CP1252[c - 0x80] : String.fromCharCode(c)
			).join('')
		);
	return parts.join('');
}

/** Which encoding the bytes are most likely in. */
export function detectEncoding(b: Uint8Array): Encoding {
	if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return 'utf-8';
	if (b[0] === 0xff && b[1] === 0xfe) return 'utf-16le';
	if (b[0] === 0xfe && b[1] === 0xff) return 'utf-16be';
	// Without a mark, UTF-16 shows as zeros in every other byte of plain text.
	const head = b.subarray(0, 4096);
	let even = 0;
	let odd = 0;
	head.forEach((c, i) => {
		if (c === 0) {
			if (i % 2) odd++;
			else even++;
		}
	});
	const half = head.length / 2;
	if (b.length % 2 === 0 && half >= 2) {
		if (odd > half * 0.3 && even < half * 0.05) return 'utf-16le';
		if (even > half * 0.3 && odd < half * 0.05) return 'utf-16be';
	}
	try {
		new TextDecoder('utf-8', { fatal: true }).decode(b);
		return 'utf-8';
	} catch {
		return 'windows-1252';
	}
}

/** A file's text, with its lines ending in \n alone and no byte order mark. */
export function decodeText(b: Uint8Array): string {
	const encoding = detectEncoding(b);
	let s: string;
	if (encoding === 'windows-1252') s = windows1252(b);
	else if (encoding === 'utf-16be') {
		// Swapped by hand: not every runtime has a UTF-16BE decoder.
		const swapped = new Uint8Array(b.length & ~1);
		for (let i = 0; i + 1 < b.length; i += 2) {
			swapped[i] = b[i + 1];
			swapped[i + 1] = b[i];
		}
		s = new TextDecoder('utf-16le').decode(swapped);
	} else s = new TextDecoder(encoding).decode(b);
	return s.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
}

/** Whether the bytes are a file of something other than text. */
export function isBinary(b: Uint8Array): boolean {
	if (detectEncoding(b).startsWith('utf-16')) return false;
	return b.subarray(0, 8192).includes(0);
}
