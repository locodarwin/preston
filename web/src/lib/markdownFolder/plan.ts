// What a project's Markdown folder should hold: a file for each section, where
// it goes and when it last changed (docs/markdown-folder.md). No text is read
// for this, so it is quick to ask again.
import { treeOf } from '../book/tree';
import { sectionPaths } from '../export/layout';
import { sectionName } from '../export/order';
import { sha256 } from '../hashid';
import type { Section } from '../sync/entities';
import type { Replica, Row } from '../sync/replica.svelte';

export interface PlannedFile {
	section: Section;
	/** From the project's folder, with / between. */
	path: string;
	/** When it was last changed, in milliseconds. */
	at: number;
	/** Changes with what its file says, apart from where other files are. */
	mark: string;
}
export interface Plan {
	files: PlannedFile[];
	/** Changes when any section's file goes elsewhere, and links to it with it. */
	layout: string;
}

export const MANUSCRIPT = 'Manuscript/';
/** What a section's file says of it, beside its text. */
const SAID = ['title', 'synopsis', 'kind', 'role', 'numbered', 'included'];

export const shortHash = (text: string): string =>
	Array.from(sha256(new TextEncoder().encode(text)).slice(0, 8), (b) =>
		b.toString(16).padStart(2, '0')
	).join('');

/** A clock's time in milliseconds: it begins with that, in digits of one length (sync/hlc.ts). */
const timeOf = (clock: string) => Number.parseInt(clock, 10) || 0;

/** When the latest of a row's fields was changed, in milliseconds. */
export const changedAt = (row: Row | undefined): number =>
	Math.max(0, ...Object.values(row?.clocks ?? {}).map(timeOf));

/**
 * A short mark of everything added to it (cyrb53): quick, as it is made of
 * whole projects every few seconds. Nothing rests on it but what is written again.
 */
class Mark {
	private a = 0xdeadbeef;
	private b = 0x41c6ce57;
	add(text: string): void {
		for (let i = 0; i < text.length; i++) {
			const c = text.charCodeAt(i);
			this.a = Math.imul(this.a ^ c, 2654435761);
			this.b = Math.imul(this.b ^ c, 1597334677);
		}
	}
	toString(): string {
		return (
			(this.a >>> 0).toString(16).padStart(8, '0') + (this.b >>> 0).toString(16).padStart(8, '0')
		);
	}
}

/**
 * The clocks that say what a section's file is: every one of them, since an
 * edit made on another device long ago can arrive after a newer one.
 */
function* clocksOf(replica: Replica, id: string, fields?: string[]): Generator<string> {
	const typed = replica.sectionUpdates(id);
	for (const [field, clock] of Object.entries(replica.get('section', id)?.clocks ?? {})) {
		// The server writes the Markdown body after each change to the text, which is
		// news only for a section with nothing else to say what its text is.
		if (field === 'body' ? !typed.length : !fields || fields.includes(field))
			yield `${field} ${clock}`;
	}
	for (const row of typed)
		for (const clock of Object.values(row.clocks)) yield `${row.id} ${clock}`;
}

/** Changes with anything in a project that its folder shows. */
export function projectMark(replica: Replica, projectId: string): string {
	const mark = new Mark();
	const add = (row: Row | undefined) => {
		for (const clock of Object.values(row?.clocks ?? {})) mark.add(clock);
	};
	const project = replica.get('project', projectId);
	add(project);
	if (typeof project?.values.series_id === 'string')
		add(replica.get('series', project.values.series_id));
	for (const s of replica.sections(projectId))
		for (const clock of clocksOf(replica, s.id)) mark.add(clock);
	return mark.toString();
}

function stateOf(replica: Replica, id: string): { at: number; mark: string } {
	const mark = new Mark();
	let at = 0;
	for (const line of clocksOf(replica, id, SAID)) {
		mark.add(line);
		at = Math.max(at, timeOf(line.slice(line.indexOf(' ') + 1)));
	}
	return { at, mark: mark.toString() };
}

/**
 * When a section was last changed in any way, being moved or deleted too, in
 * milliseconds; null for one the library doesn't have at all.
 */
export function knownAt(replica: Replica, id: string): number | null {
	const row = replica.get('section', id);
	return row ? Math.max(changedAt(row), stateOf(replica, id).at) : null;
}

export function planOf(replica: Replica, projectId: string): Plan {
	const nodes = sectionPaths(treeOf(replica.sections(projectId)), ({ section }) =>
		sectionName({ ...section, body: {}, children: [] })
	);
	const files = nodes.map(({ node, path }) => ({
		section: node.section,
		path: `${MANUSCRIPT}${path}`,
		...stateOf(replica, node.section.id)
	}));
	return { files, layout: shortHash(files.map((f) => `${f.section.id} ${f.path}`).join('\n')) };
}
