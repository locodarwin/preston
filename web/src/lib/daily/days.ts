// Days as daily notes have them: a date where the person is, such as 2026-12-22, and no
// moment, so that a day written in one time zone is the same day in another.
import { dayOf } from '../find/days';
import { rightNow } from '../sync/deviceClock';

/** The day it is, now. */
export const dayNow = (): string => dayOf(new Date(rightNow()));

/** Whether a text is a day, such as 2026-12-22. */
export function isDay(s: string | null | undefined): s is string {
	return !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && dayOf(new Date(`${s}T12:00`)) === s;
}

/** The day so many days later, or earlier. By noon, which every day has, whatever the clocks do. */
export function addDays(day: string, by: number): string {
	const d = new Date(`${day}T12:00`);
	d.setDate(d.getDate() + by);
	return dayOf(d);
}

/** How long until midnight, in milliseconds. */
export const untilMidnight = (): number =>
	new Date(`${addDays(dayNow(), 1)}T00:00`).getTime() - new Date(rightNow()).getTime();
