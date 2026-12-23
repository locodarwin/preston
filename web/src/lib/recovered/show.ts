// The way to Recovered text, on a message. Apart from notice.ts, which brings the
// whole editor along to read what was kept.
import { goto } from '$app/navigation';
import { resolve } from '$app/paths';

export const toRecovered = {
	label: 'Show',
	run: () => void goto(resolve('/(app)/recovered'))
};
