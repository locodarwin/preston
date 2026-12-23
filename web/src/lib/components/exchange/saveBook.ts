// Saves an imported book in a library: as a new project, or into one there is.
// It is one step, which the undo it answers with takes back whole. Everything
// is made on the device, so it needs no connection.
import { placeForNew, treeOf } from '../../book/tree';
import type { BookSection, ImportedBook, Notice } from '../../book/types';
import { ImportError, Notices, Pace, type ImportOptions } from '../../import/common';
import { dropPictures, keepPictures, trashPictures } from '../../sync/book/pictures';
import { createProject, type ProjectFields } from '../../sync/data';
import { engine } from '../../sync/engine.svelte';
import type { ProjectType, Values } from '../../sync/entities';
import { ROWS } from '../../sync/liveBody';
import { keyBetween } from '../../sync/sortkey';
import { uuid } from '../../uuid';

export type Destination =
	| { kind: 'new'; fields: ProjectFields & { name: string; type: ProjectType } }
	| { kind: 'add'; projectId: string };

export interface Saved {
	projectId: string;
	/** The first section made, to go to. */
	sectionId: string | null;
	/** What could not be saved. */
	notices: Notice[];
	/** Takes back all of it. */
	undo: () => Promise<void>;
}

/** So many keys in a row between two, as short as can be. */
export function keysBetween(before: string | null, after: string | null, count: number): string[] {
	if (count <= 0) return [];
	if (after === null) {
		const out: string[] = [];
		for (let last = before; out.length < count;) out.push((last = keyBetween(last, null)));
		return out;
	}
	const middle = keyBetween(before, after);
	const left = Math.floor((count - 1) / 2);
	return [
		...keysBetween(before, middle, left),
		middle,
		...keysBetween(middle, after, count - 1 - left)
	];
}

interface NewSection {
	id: string;
	values: Values;
	rows: string[];
}

export async function saveBook(
	ws: string,
	book: ImportedBook,
	to: Destination,
	options: ImportOptions = {}
): Promise<Saved> {
	const replica = engine.replica(ws);
	if (!replica) throw new ImportError('That library is not loaded yet.');
	const { pointed, rowsOfText } = await import('./sectionDocs');
	options.signal?.throwIfAborted();
	const notices = new Notices();
	const pace = new Pace(options);
	const added = to.kind === 'add' ? to.projectId : null;
	const project = added ? replica.anyProject(added) : undefined;
	if (added && (!project || project.deletedAt || project.archivedAt))
		throw new ImportError('That project can’t be changed now.');
	// Pictures need the project, so a new one is made for them first: with
	// nothing in it, and taken back if the rest goes wrong.
	let made: ReturnType<typeof engine.track> | null = null;
	let projectId = added ?? '';
	let kept: string[] = [];
	const takeBack = async () => {
		await made?.undo();
		if (kept.length) await dropPictures(kept);
	};
	try {
		if (to.kind === 'new') {
			made = engine.track(async () => {
				projectId = await createProject(ws, to.fields, { empty: true });
			});
			await made.done;
		}
		const places = new Map<string, string>();
		if (book.files.length) {
			const answers = await keepPictures(ws, projectId, book.files);
			answers.forEach((a, i) => {
				const { name } = book.files[i];
				if ('src' in a) places.set(name, a.src);
				else notices.add('left-out', name, a.refused);
			});
			kept = [...places.values()];
		}

		// Laid out before anything is written, and read in pieces.
		const live = replica.sections(projectId);
		const place = placeForNew(treeOf(live), 'part');
		const list: NewSection[] = [];
		let count = 0;
		const size = (s: BookSection[]) => {
			for (const x of s) {
				count++;
				size(x.children);
			}
		};
		size(book.sections);
		const lay = async (
			sections: BookSection[],
			parent: string | null,
			from: string | null,
			until: string | null
		) => {
			const keys = keysBetween(from, until, sections.length);
			for (const [i, s] of sections.entries()) {
				await pace.step(list.length / count);
				const id = uuid();
				list.push({
					id,
					values: {
						project_id: projectId,
						parent_id: parent,
						kind: s.kind,
						role: s.role,
						title: s.title.trim(),
						numbered: s.numbered,
						included: s.included,
						sort_key: keys[i]
					},
					rows: rowsOfText(pointed(s.body, places))
				});
				await lay(s.children, id, null, null);
			}
		};
		const { before, after } = place;
		await lay(
			book.sections,
			null,
			before,
			before !== null && after !== null && before >= after ? null : after
		);
		options.signal?.throwIfAborted();

		// All of it in one write, so the device keeps the whole book or none.
		const write = () =>
			engine.together(ws, () => {
				for (const s of list) {
					// A new project is undone as a whole, and its sections come back with it.
					void engine.mutate(ws, 'section', s.id, s.values, { undoable: !made });
					for (const data of s.rows)
						void engine.mutate(
							ws,
							ROWS.section.entity,
							uuid(),
							{ [ROWS.section.field]: s.id, data, deleted_at: null },
							{ undoable: false }
						);
				}
			});
		// A new project has its pictures in the trash with it. Others go there with
		// their text, at the same time, to come back with it.
		const edit = made
			? { done: write(), undo: made.undo }
			: engine.track(write, kept.length ? (at) => trashPictures(kept, at) : undefined);
		await edit.done;
		pace.done();
		return {
			projectId,
			sectionId: list[0]?.id ?? null,
			notices: notices.list(),
			undo: async () => void (await edit.undo())
		};
	} catch (err) {
		await takeBack().catch((e) => console.warn('Preston: a stopped import was not taken back:', e));
		throw err;
	}
}
