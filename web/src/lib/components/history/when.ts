// When a version or a draft is from, as the history says it.
import { formatClock, formatDate } from '../../dates';

const dayOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const DAY = 86_400_000;

/** "Today", "Yesterday", "December 14", or with the year when it was another. */
export function day(at: string | Date, now = new Date()): string {
	const d = new Date(at);
	// A day may be an hour longer or shorter than that.
	const ago = Math.round((dayOf(now) - dayOf(d)) / DAY);
	if (ago === 0) return 'Today';
	if (ago === 1) return 'Yesterday';
	return formatDate(d, { month: 'long' }, undefined, now);
}

/** "Today, 3:20 PM", "December 14, 9:12 PM". */
export function moment(at: string | Date, now = new Date()): string {
	return `${day(at, now)}, ${formatClock(new Date(at))}`;
}
