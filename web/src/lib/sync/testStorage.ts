// What the tests of the sync code have for localStorage.
import type { Entry } from './journal';

/** A localStorage over `kept`. It holds no more characters than `room` says, as a full one does. */
export const testStorage = (kept: Map<string, string>, room = () => Infinity): Storage => ({
	getItem: (k) => kept.get(k) ?? null,
	setItem: (k, v) => {
		const rest = [...kept].filter(([name]) => name !== k);
		if (rest.reduce((n, [, held]) => n + held.length, v.length) > room())
			throw new DOMException('No room.', 'QuotaExceededError');
		kept.set(k, v);
	},
	removeItem: (k) => void kept.delete(k),
	clear: () => kept.clear(),
	key: (i) => [...kept.keys()][i] ?? null,
	get length() {
		return kept.size;
	}
});

/** What the journal in there has, as it was put there. */
export const journalIn = (kept: Map<string, string>): Entry[] =>
	[...kept].filter(([k]) => k.startsWith('preston.journal/')).map(([, v]) => JSON.parse(v));
