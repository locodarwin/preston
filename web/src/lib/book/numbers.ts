// The numbers chapters and parts take, as the manuscript page works them out
// (manuscript/outline.ts), so the contents and the page always agree.
import { place } from '../manuscript/outline';
import type { SectionRow } from '../manuscript/source';

/** By section ID, given a project's sections in order; one without a number is not in it. */
export function numbersOf(sections: readonly SectionRow[]): Map<string, number> {
	return new Map(place(sections).flatMap((p) => (p.number === null ? [] : [[p.row.id, p.number]])));
}
