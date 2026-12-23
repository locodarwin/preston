// Documents whose edits the server refused and the device took back (a note
// locked meanwhile): an editor holding one builds it again from its rows,
// so the words taken back leave the screen too and nothing typed after them
// builds on what the server never had.
const resets = $state<Record<string, number>>({});
/** The same, for what an effect does as it ends: Svelte shows it the state from before. */
const now: Record<string, number> = {};

/** How many times a document (liveBody.ts's docKey) has been taken back. */
export function resetsOf(key: string): number {
	return resets[key] ?? 0;
}

/** As resetsOf, at any time, and watched by nothing. */
export function resetsNow(key: string): number {
	return now[key] ?? 0;
}

export function resetDoc(key: string) {
	now[key] = (now[key] ?? 0) + 1;
	resets[key] = now[key];
}
