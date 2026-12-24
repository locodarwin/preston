// The notes of a subnotebook as a table: what is in each cell, and which rows show in
// what order. Pure: noteTable.spec.ts tries it.
import { noteTitle } from './notes';
import type { FieldKind, Note, NoteTemplate } from './sync/entities';
import type { Replica } from './sync/replica.svelte';

export interface Column {
	/** The ID of a template's field, or one of the few that every note has. */
	id: string;
	name: string;
	kind: FieldKind | 'name' | 'template' | 'tags' | 'time';
	/** What can be picked to filter by; a column without them is filtered by words. */
	choices?: string[];
}

export interface TableRow {
	note: Note;
	/** What each column says, as it is sorted and filtered. */
	text: Record<string, string>;
	/** The ID that a link or a picture is. */
	of: Record<string, string>;
}

const NAME: Column = { id: 'name', name: 'Name', kind: 'name' };
const TAGS: Column = { id: 'tags', name: 'Tags', kind: 'tags' };
const TIMES: Column[] = [
	{ id: 'changed', name: 'Changed', kind: 'time' },
	{ id: 'made', name: 'Created', kind: 'time' }
];

/** The templates that some notes go by, the one of most notes first. */
export function templatesOf(notes: Note[], templates: NoteTemplate[]): NoteTemplate[] {
	const count = new Map<string, number>();
	for (const n of notes)
		if (n.templateId) count.set(n.templateId, (count.get(n.templateId) ?? 0) + 1);
	return templates
		.filter((t) => count.has(t.id))
		.sort((a, b) => count.get(b.id)! - count.get(a.id)!);
}

/** The columns for the notes of one template, or, without one, for all of them. */
export function columnsOf(template: NoteTemplate | undefined, used: NoteTemplate[]): Column[] {
	const own: Column[] = template
		? template.fields.map(({ id, name, kind, choices }) => ({
				id,
				name,
				kind,
				...(kind === 'choice' && choices?.length ? { choices } : {})
			}))
		: used.length
			? [{ id: 'template', name: 'Template', kind: 'template', choices: used.map((t) => t.name) }]
			: [];
	return [NAME, ...own, TAGS, ...TIMES];
}

export function rowsOf(replica: Replica, notes: Note[], columns: Column[]): TableRow[] {
	return notes.map((note) => {
		const text: Record<string, string> = {};
		const of: Record<string, string> = {};
		const fields = new Map(replica.noteFields(note.id).map((f) => [f.fieldId, f.value]));
		for (const c of columns) {
			const value = fields.get(c.id) ?? '';
			switch (c.kind) {
				case 'name':
					text[c.id] = noteTitle(note);
					break;
				case 'tags':
					text[c.id] = note.tags.map((t) => `#${t}`).join(' ');
					break;
				case 'template':
					text[c.id] = replica.template(note.templateId)?.name ?? '';
					break;
				case 'time':
					text[c.id] = c.id === 'made' ? note.createdAt : replica.noteSaid(note.id);
					break;
				case 'link': {
					const to = value && replica.isLive(value) ? replica.note(value) : undefined;
					text[c.id] = to ? noteTitle(to) : '';
					of[c.id] = to ? to.id : '';
					break;
				}
				case 'picture':
					text[c.id] = value ? 'Picture' : '';
					of[c.id] = value;
					break;
				default:
					text[c.id] = value;
			}
		}
		return { note, text, of };
	});
}

const words = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** The rows that every filter lets through, by one column. What says nothing there comes last, either way. */
export function shownRows(
	rows: TableRow[],
	columns: Column[],
	sort: { by: string; down: boolean },
	filters: Record<string, string>
): TableRow[] {
	const by = columns.find((c) => c.id === sort.by) ?? columns[0];
	const asked = columns.flatMap((c) => {
		const want = (filters[c.id] ?? '').trim().toLocaleLowerCase();
		return want ? [{ id: c.id, want, whole: !!c.choices }] : [];
	});
	const compare = (a: string, b: string) =>
		by.kind === 'number'
			? Number(a) - Number(b)
			: by.kind === 'time'
				? Date.parse(a) - Date.parse(b)
				: words.compare(a, b);
	return rows
		.filter((r) =>
			asked.every(({ id, want, whole }) => {
				const has = r.text[id].toLocaleLowerCase();
				return whole ? has === want : has.includes(want);
			})
		)
		.sort((a, b) => {
			const [x, y] = [a.text[by.id], b.text[by.id]];
			if (!x || !y) return x ? -1 : y ? 1 : 0;
			return sort.down ? compare(y, x) : compare(x, y);
		});
}
