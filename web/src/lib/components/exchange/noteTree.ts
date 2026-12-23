// Imported notes as a tree for their preview.
import type { DetailedNotes } from '../../import/details';
import type { ImportedNotes } from '../../import/types';

export interface NoteRow {
	path: string;
	title: string;
	children: NoteRow[];
}

/** The notes under one another. One whose parent did not come along is at the top. */
export function noteTree({ notes }: Pick<ImportedNotes, 'notes'>): NoteRow[] {
	const rows = new Map(
		notes.map((p) => [p.path, { path: p.path, title: p.title, children: [] as NoteRow[] }])
	);
	const parentOf = new Map(notes.map((p) => [p.path, p.parent]));
	/** Whether going up from a note comes back to it. */
	const loops = (path: string) => {
		const seen = new Set<string>();
		for (let at: string | null | undefined = path; at; at = parentOf.get(at)) {
			if (seen.has(at)) return true;
			seen.add(at);
		}
		return false;
	};
	const top: NoteRow[] = [];
	for (const p of notes) {
		const parent = p.parent === null || loops(p.path) ? undefined : rows.get(p.parent);
		(parent?.children ?? top).push(rows.get(p.path)!);
	}
	return top;
}

const say = (n: number, one: string) =>
	n ? [`${n.toLocaleString('en-US')} ${n === 1 ? one : `${one}s`}`] : [];

/** "120 notes, 14 pictures, 2 other files, 9 planned notes". */
export function notesSummary({ notes, files, planned, templates = [] }: DetailedNotes): string {
	const pictures = files.filter((f) => f.mime.startsWith('image/')).length;
	return (
		[
			...say(notes.length, 'note'),
			...say(pictures, 'picture'),
			...say(files.length - pictures, 'other file'),
			...say(templates.length, 'template'),
			...say(planned.length, 'planned note')
		].join(', ') || 'Nothing'
	);
}
