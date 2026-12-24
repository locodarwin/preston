// Days as search takes them: as they are written, 2026-01-31, from midnight to
// midnight where this device is.
import { weekStart } from '../dates';

/** When a day starts, or another so many days later, in milliseconds. */
export function dayStart(day: string, later = 0): number {
	const d = new Date(`${day}T00:00`);
	if (later) d.setDate(d.getDate() + later);
	return d.getTime();
}

/** A moment's day here. */
export const dayOf = (d: Date): string =>
	[
		String(d.getFullYear()).padStart(4, '0'),
		String(d.getMonth() + 1).padStart(2, '0'),
		String(d.getDate()).padStart(2, '0')
	].join('-');

/** The first day of the week a moment is in, as the person starts theirs. */
export function firstOfWeek(now: Date): string {
	const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
	d.setDate(d.getDate() - ((d.getDay() - weekStart() + 7) % 7));
	return dayOf(d);
}
