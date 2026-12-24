// The voice note being recorded in this window, for what shows it. What records it
// (recorder.ts) loads when the first one is begun.

export interface Now {
	id: string;
	note: string;
	/** How long it is so far, in seconds. */
	seconds: number;
}

export const recording = $state<{ now: Now | null }>({ now: null });
