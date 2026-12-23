// How long ago something was, short enough for the end of a row in a list.
import { formatDate, weekdayName } from './dates';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The days between two moments, by the calendar here. */
function daysBetween(then: Date, now: Date): number {
	const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
	return Math.round((day(now) - day(then)) / 86_400_000);
}

/** "Now", "9 min", "2 h", "Yesterday", "Sunday", "Dec 14". */
export function ago(then: Date, now = new Date()): string {
	const past = now.getTime() - then.getTime();
	if (past < MINUTE) return 'Now';
	if (past < HOUR) return `${Math.floor(past / MINUTE)} min`;
	const days = daysBetween(then, now);
	if (days <= 0) return `${Math.floor(past / HOUR)} h`;
	if (days === 1) return 'Yesterday';
	if (days < 7) return weekdayName(then.getDay(), 'long');
	return formatDate(then);
}
