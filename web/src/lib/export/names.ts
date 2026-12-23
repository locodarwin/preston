// File names made from titles, safe on Windows and Linux alike: a title is
// whatever somebody typed, and may hold a path, a device's name or nothing.
import { cleanLine } from './text';

// Names Windows keeps for devices, with any extension after them.
const DEVICES = /^(con|prn|aux|nul|conin\$|conout\$|clock\$|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i;
// Marks that change how the letters around them read, and other unseen ones,
// which could make a name look like another.
const UNSEEN = /[\u00ad\u061c\u180e\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;

const MOST_CHARS = 80;
const MOST_BYTES = 180;

/** A title as a file's name without its extension: never empty, a path or a device. */
export function safeName(title: string, fallback = 'Untitled'): string {
	const words = cleanLine(title)
		.normalize('NFC')
		.replace(UNSEEN, '')
		// "Dust: A Life" reads best as "Dust - A Life".
		.replace(/\s*:\s+/g, ' - ')
		.replace(/[<>:"/\\|?*\u007f-\u009f]+/g, '-')
		// "Book.{645FF040-5081-101B-9F08-00AA002F954E}" would be the Recycle Bin.
		.replace(/\.\{/g, '-{')
		.replace(/\s+/g, ' ');
	// A dot first hides a file, a dash first reads as an option, and Windows
	// drops a dot or a space at the end.
	const trim = (s: string) => s.replace(/^[.\-\s]+/, '').replace(/[.\-\s]+$/, '');
	const encoder = new TextEncoder();
	let name = '';
	let bytes = 0;
	let count = 0;
	for (const c of trim(words)) {
		bytes += encoder.encode(c).length;
		if (bytes > MOST_BYTES || ++count > MOST_CHARS) break;
		name += c;
	}
	name = trim(name);
	if (!name) return fallback;
	return DEVICES.test(name) ? `${name.replace(DEVICES, '$1_$2')}` : name;
}

/** Gives out names in one folder, none of them twice, whatever their case. */
export class NamesInFolder {
	private taken = new Set<string>();

	take(name: string, extension = ''): string {
		for (let n = 1; ; n++) {
			const full = `${name}${n > 1 ? ` (${n})` : ''}${extension}`;
			// Both ways, since two small letters can have one capital, as Greek's two of s do.
			const key = full.normalize('NFKC').toUpperCase().toLowerCase();
			if (this.taken.has(key)) continue;
			this.taken.add(key);
			return full;
		}
	}
}
