// The voice notes recorded on this device that are to become text by themselves, for who
// turned that on, until it is done. Under a preston. key, so signing out forgets it.
import { preferences } from '../preferences.svelte';

const KEY = 'preston.voice.toWrite';
const KEEP = 50;

function read(): string[] {
	try {
		const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
		return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
	} catch {
		return [];
	}
}
function write(all: string[]) {
	try {
		if (all.length) localStorage.setItem(KEY, JSON.stringify(all.slice(-KEEP)));
		else localStorage.removeItem(KEY);
	} catch {
		// It is turned into text by pressing, then.
	}
}

export const toWrite = {
	/** One that is being recorded. */
	begun(id: string) {
		if (preferences.current.voiceText) write([...read(), id]);
	},
	has: (id: string) => read().includes(id),
	done: (id: string) => write(read().filter((x) => x !== id))
};
