// Keeps the writing in edits that are about to be taken back, before they
// are. Loaded with the engine, so it is small and reads no live document:
// read.ts does that afterward, and can be tried again if it fails.
import { noteName } from '../noteName';
import type { Entity, Values } from '../sync/entities';
import type { Picture } from '../sync/db';
import { docKey } from '../sync/liveBody';
import { sayNoRoom } from '../sync/noRoom';
import type { Edit, Op, Replica, Row } from '../sync/replica.svelte';
import { renamedIn, tagsChangedTo } from '../tags';
import { madeAt } from '../uuid';
import type { DrawnRow } from './drawings';
import {
	recoveredDB,
	type Part,
	type Recovered,
	type RecoveredFile,
	type RecoveredKind
} from './store';

/** The fields a person writes in, and what each is called. */
export const WRITTEN: Partial<
	Record<Entity, { kind: RecoveredKind; fields: Record<string, string> }>
> = {
	subnotebook: { kind: 'subnotebook', fields: { name: 'Name', description: 'Description' } },
	note: {
		kind: 'note',
		fields: { title: 'Title', aliases: 'Other names', tags: 'Tags', body: 'Text' }
	},
	note_template: {
		kind: 'template',
		fields: { name: 'Name', fields: 'Fields', tags: 'Tags', body: 'Text' }
	},
	dictionary_word: { kind: 'word', fields: { word: 'Word' } },
	note_comment: { kind: 'comment', fields: { body: 'Comment' } },
	drawing_shape: { kind: 'drawing', fields: { text: 'Text' } },
	// The text is what its shapes say, when a drawing is kept whole (restored.ts).
	note_drawing: { kind: 'drawing', fields: { name: 'Name', text: 'Text' } },
	// One that was not uploaded yet goes along as it is.
	file: { kind: 'file', fields: {} }
};

export const NO_REASON = 'The server gave no reason.';

export interface Refused {
	op: Op;
	/** The server's words, or empty when it gave none. */
	why: string;
	/** What goes along with the words. */
	file?: RecoveredFile;
}

/** A picture or file that waited here and can't be sent, for keep(), named so that it is kept once. */
export function lostFile(p: Picture, why: string): Refused {
	const { id, name, mime, bytes } = p;
	const at = madeAt(id) ?? p.since ?? Date.now();
	const hlc = `${String(at).padStart(13, '0')}-0000-file`;
	return {
		op: { opId: `file:${id}`, entity: 'file', id, hlc, fields: { name } },
		why,
		file: { name, mime, bytes }
	};
}

/** What is asked of a copy: what things are called, and the rest of a document. */
export type Names = Pick<Replica, 'get' | 'noteUpdates' | 'gone'> & {
	readonly rows: ReadonlyMap<string, Row>;
};

/** The note an op types in, or null for any other edit. */
export function typingIn(op: Edit, replica?: Names): string | null {
	return op.entity === 'note_update' ? noteOf(op, replica) : null;
}

/** The note an edit is to, or to something on. An edit of a row there already does not say, but the row does. */
export function noteOf(op: Edit, replica?: Names): string | null {
	if (op.entity === 'note') return op.id;
	const id = op.fields.note_id ?? replica?.get(op.entity, op.id)?.values.note_id;
	return typeof id === 'string' && id ? id : null;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

const tagsIn = (v: unknown): string[] =>
	Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

/** What a field holds, as words: a list's items, and a template's fields by their names. */
const wordsIn = (v: unknown): string =>
	Array.isArray(v)
		? v
				.map((x) => str(x) || str((x as Values | null)?.name))
				.filter(Boolean)
				.join(', ')
		: str(v);

/** What tells an item of a list from the others: a template's field by its ID, a name by itself. */
export const itemKey = (x: unknown): string => str((x as Values | null)?.id) || JSON.stringify(x);

/** Whether two items say the same, in whatever order they say it. */
export function sameItem(a: unknown, b: unknown): boolean {
	const text = (x: unknown) => JSON.stringify(x ?? null);
	if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return text(a) === text(b);
	const [one, other] = [a, b] as Values[];
	return Object.keys({ ...one, ...other }).every((k) => text(one[k]) === text(other[k]));
}

/**
 * A list as one more edit leaves it. Two windows may each have changed it with nothing of
 * the other's in sight, so of what is there only what the edit took out goes.
 */
function listAfter(list: unknown[], op: Op, field: string): unknown[] {
	const byKey = (v: unknown) =>
		new Map((Array.isArray(v) ? v : []).map((x: unknown) => [itemKey(x), x]));
	const [mine, was] = [byKey(op.fields[field]), byKey(op.was?.[field])];
	const left = new Map<string, unknown>();
	for (const [key, x] of byKey(list)) {
		if (mine.has(key)) left.set(key, sameItem(mine.get(key), was.get(key)) ? x : mine.get(key));
		else if (!was.has(key)) left.set(key, x);
	}
	for (const [key, x] of mine) if (!left.has(key)) left.set(key, x);
	return [...left.values()];
}

/** When an edit was made: its clock starts with the time. */
const writtenAt = (op: Op) => new Date(Number(op.hlc.slice(0, 13)) || Date.now()).toISOString();

/** What has a name of its own. */
type Named = 'subnotebook' | 'note' | 'template';

/**
 * A person's recovered text, to add to. What is there already is read once, however
 * much is added: a whole notebook may be.
 */
export class Shelf {
	/** The edits it has. */
	readonly ops = new Set<string>();
	/** What things in it were called last, by notebook and key. */
	readonly #names = new Map<string, Pick<Recovered, 'name' | 'where'>>();
	#read = 0;

	private constructor(readonly user: string) {}

	static async of(user: string): Promise<Shelf> {
		const shelf = new Shelf(user);
		await shelf.#more();
		return shelf;
	}

	/** One to put writing on that this device has no room for. */
	static bare = (user: string) => new Shelf(user);

	/** Reads what was added since, by another tab too. */
	async #more() {
		await recoveredDB.texts
			.where(':id')
			.above(this.#read)
			.each((r) => {
				this.#read = Math.max(this.#read, r.n!);
				if (r.user !== this.user) return;
				for (const op of r.ops) this.ops.add(op);
				this.#names.set(`${r.ws} ${r.key}`, { name: r.name, where: r.where });
			});
	}

	was(ws: string, key: string) {
		return this.#names.get(`${ws} ${key}`);
	}

	/** Adds these in one write, but for those whose edits it has. Says how many. */
	async add(entries: Recovered[]): Promise<number> {
		if (!entries.length) return 0;
		return recoveredDB.transaction('rw', recoveredDB.texts, async () => {
			await this.#more();
			const fresh = entries.filter((e) => !e.ops.some((op) => this.ops.has(op)));
			await recoveredDB.texts.bulkAdd(fresh);
			return fresh.length;
		});
	}
}

/** What things were called and where they were, from the replica or what was kept before. */
function namesFrom(ws: string, shelf: Shelf, refused: Refused[], replica?: Names) {
	// What a row held here, or, once its own creation was taken back, what was kept of it.
	const valuesOf = (entity: Entity, id: string): Values | undefined =>
		replica?.get(entity, id)?.values ??
		(entity === 'note' ? replica?.gone.get(id)?.values : undefined) ??
		refused.find((r) => r.op.entity === entity && r.op.id === id)?.op.fields;
	const nameOf = (kind: Named, id: string): string => {
		const v = valuesOf(kind === 'template' ? 'note_template' : kind, id);
		if (!v) return shelf.was(ws, `${kind}:${id}`)?.name ?? '';
		return kind === 'note' ? noteName(str(v.title), str(v.body)) : str(v.name).trim();
	};
	/** The subnotebook a note is in, or that it was in this person's Unfiled. */
	const whereIs = (kind: RecoveredKind, id: string): string => {
		if (kind !== 'note') return '';
		const v = valuesOf(kind, id);
		if (!v) return shelf.was(ws, `${kind}:${id}`)?.where ?? '';
		const subnotebook = str(v.subnotebook_id);
		return subnotebook ? nameOf('subnotebook', subnotebook) : v.unfiled_by ? 'Unfiled' : '';
	};
	return { valuesOf, nameOf, whereIs };
}

/**
 * Keeps the writing in refused edits and says how many things were kept.
 * Call it before the edits are taken back: names and the rest of a document
 * come from the replica as it stands. It rejects if the device could not
 * keep them, and then the edits must stay where they are.
 */
export async function keep(
	user: string,
	ws: string,
	refused: Refused[],
	replica?: Names,
	shelf?: Shelf
): Promise<number> {
	shelf ??= await Shelf.of(user);
	const made = await writingIn(shelf, ws, refused, replica);
	await shelf.add(made);
	return made.length;
}

/** The writing in edits, thing by thing, but for what the shelf has already. */
export async function writingIn(
	shelf: Shelf,
	ws: string,
	refused: Refused[],
	replica?: Names
): Promise<Recovered[]> {
	const { user } = shelf;
	const known = shelf.ops;
	const made = new Map<string, Recovered>();

	const { valuesOf, nameOf, whereIs } = namesFrom(ws, shelf, refused, replica);

	const entry = (kind: RecoveredKind, id: string, name: string, where: string, r: Refused) => {
		const key = `${kind}:${id}`;
		let e = made.get(key);
		if (!e) {
			e = {
				user,
				ws,
				key,
				kind,
				name,
				where,
				at: writtenAt(r.op),
				why: r.why || NO_REASON,
				parts: [],
				ops: [],
				updates: [],
				fresh: true
			};
			made.set(key, e);
		}
		e.ops.push(r.op.opId);
		const at = writtenAt(r.op);
		if (at > e.at) e.at = at;
		return e;
	};

	/** The lists as the edits so far leave them, by row and field. */
	const lists = new Map<string, unknown[]>();
	const drawings = new Map<string, Refused[]>();
	for (const r of refused) {
		const { op } = r;
		if (known.has(op.opId)) continue;
		// One that was put together already has its picture and its words (restored.ts).
		const isWhole = !!r.file || op.opId.startsWith('restored:');
		const drawing = isWhole ? '' : drawingOf(op, valuesOf(op.entity, op.id));
		if (drawing) {
			drawings.set(drawing, [...(drawings.get(drawing) ?? []), r]);
			continue;
		}
		const note = typingIn(op, replica);
		if (note) {
			const data = str(op.fields.data);
			if (!data) continue;
			const e = entry('note', note, nameOf('note', note), whereIs('note', note), r);
			e.updates.push(data);
			e.rows ??= rowsOf(note, replica, refused);
			continue;
		}
		// What is on a note is found by the note.
		const on = str(valuesOf(op.entity, op.id)?.note_id);
		if (op.entity === 'note_field') {
			const part = fieldPart(op, valuesOf(op.entity, op.id), nameOf);
			if (part && on) put(entry('note', on, nameOf('note', on), whereIs('note', on), r), [part]);
			continue;
		}
		const written = WRITTEN[op.entity];
		if (!written) continue;
		const parts: Part[] = [];
		for (const [field, label] of Object.entries(written.fields)) {
			let value: unknown = op.fields[field];
			if (Array.isArray(value)) {
				const list = `${op.entity}:${op.id}:${field}`;
				const before = lists.get(list) ?? [];
				// A tag called something else is nobody's words, and its old name is still there.
				const renamed = field === 'tags' ? renamedIn(tagsIn(op.was?.tags), tagsIn(value)) : null;
				value = renamed
					? tagsChangedTo(tagsIn(before), renamed.from, renamed.to)
					: listAfter(before, op, field);
				lists.set(list, value as unknown[]);
			}
			const text = wordsIn(value);
			if (text.trim()) parts.push({ label, text });
		}
		if (!parts.length && !r.file) continue;
		const { kind } = written;
		const name =
			kind === 'comment' || kind === 'drawing'
				? on && nameOf('note', on)
				: kind === 'word'
					? ''
					: kind === 'file'
						? str(op.fields.name)
						: nameOf(kind, op.id);
		const e = entry(kind, op.id, name, whereIs(kind, op.id), r);
		put(e, parts);
		if (r.file) e.file = r.file;
	}
	for (const [id, edits] of drawings) {
		const { note, name, shapes } = drawn(user, id, edits, replica);
		const text = shapes.length ? (await import('./drawings')).wordsOf(shapes) : '';
		const file = shapes.length
			? await (await import('./drawings')).pictureFile(ws, shapes, name)
			: undefined;
		if (!file && !name.trim() && !text) continue;
		for (const r of edits) {
			const e = entry('drawing', id, nameOf('note', note), '', r);
			put(e, [
				...(name.trim() ? [{ label: 'Name', text: name }] : []),
				...(text ? [{ label: 'Text', text }] : [])
			]);
			if (file) e.file = file;
		}
	}
	return [...made.values()];
}

/** The drawing an edit is to, or empty. */
function drawingOf(op: Edit, row?: Values): string {
	if (op.entity === 'note_drawing') return op.id;
	return op.entity === 'drawing_shape' ? str(op.fields.drawing_id ?? row?.drawing_id) : '';
}

/**
 * What to keep of a drawing for the edits to it: the shapes they made or changed, as they
 * are by now. One that this person began is kept whole, with what was sent before.
 */
function drawn(user: string, id: string, edits: Refused[], replica?: Names) {
	const rows = new Map<string, DrawnRow>();
	const held = replica?.get('note_drawing', id)?.values;
	const made = edits.find((r) => r.op.entity === 'note_drawing' && r.op.fields.note_id)?.op.fields;
	const isTouched = edits.some((r) => r.op.entity === 'drawing_shape');
	if (made || (isTouched && held?.made_by === user))
		for (const r of replica?.rows.values() ?? [])
			if (r.entity === 'drawing_shape' && r.values.drawing_id === id) rows.set(r.id, r);
	let name = str(made?.name);
	let note = str(made?.note_id ?? held?.note_id);
	for (const { op } of edits) {
		if (op.entity === 'note_drawing') {
			name = str(op.fields.name) || name;
			continue;
		}
		const values = rows.get(op.id)?.values ?? replica?.get(op.entity, op.id)?.values;
		note ||= str(op.fields.note_id ?? values?.note_id);
		rows.set(op.id, { id: op.id, values: { ...values, ...op.fields } });
	}
	// A change of a shape that is not here says too little to draw it by, but for its words.
	const shapes = [...rows.values()].filter(
		(r) => r.values.deleted_at == null && (r.values.kind || str(r.values.text).trim())
	);
	return { note, name, shapes };
}

/** What was written in a field of a note, under the field's name; a link by the note's name. */
function fieldPart(
	op: Op,
	field: Values | undefined,
	nameOf: (kind: Named, id: string) => string
): Part | null {
	const value = str(op.fields.value);
	// Its name is all there is of one that is not filled in yet.
	if (!value.trim() && 'name' in op.fields && !field?.field_id) {
		const name = str(op.fields.name);
		return name.trim() ? { label: 'Field', text: name } : null;
	}
	// A picture is a file, which is still on the note.
	if (!value.trim() || field?.kind === 'picture') return null;
	const text = field?.kind === 'link' ? nameOf('note', value) : value;
	return text ? { label: str(field?.name) || 'Field', text } : null;
}

/** Adds text to what is kept. Of two edits of one field, the later has what the person left there. */
function put(e: Recovered, parts: Part[]) {
	for (const p of parts) {
		const same = e.parts.find((x) => x.label === p.label);
		if (same) same.text = p.text;
		else e.parts.push(p);
	}
}

/** The rows of a document that were not refused, as this device has them. */
function rowsOf(note: string, replica?: Names, refused: Refused[] = []): string[] {
	const out = new Set(refused.map((r) => r.op.id));
	return (replica?.noteUpdates(note) ?? [])
		.filter((r) => !out.has(r.id))
		.map((r) => str(r.values.data));
}

/** Typing that there is no room for yet: it is in this page only. */
const roomless = new Map<object, { user: string; ws: string; note: string; typing: Typing }>();
export const roomlessTyping = (user: string): Recovered[] =>
	[...roomless.values()]
		.filter((t) => t.user === user)
		.map(({ ws, note, typing }) => typingOf(Shelf.bare(user), ws, note, typing));

/** Keeps typing not sent yet in a document whose earlier typing was refused. */
export async function keepTyping(
	user: string,
	ws: string,
	note: string,
	data: string,
	replica?: Names
): Promise<void> {
	const at = new Date().toISOString();
	const typing = { at, typed: data, rows: rowsOf(note, replica), why: '' };
	for (let wait = 1000; ; wait = Math.min(30_000, wait * 2))
		try {
			const shelf = await Shelf.of(user);
			await shelf.add([typingOf(shelf, ws, note, typing, replica)]);
			roomless.delete(typing);
			return sayNoRoom('typing', null);
		} catch (err) {
			// Nothing else has it, so it is tried until there is room.
			console.warn('Preston: typing not in Recovered text yet:', err);
			roomless.set(typing, { user, ws, note, typing });
			sayNoRoom('typing', 'typed');
			await new Promise((done) => setTimeout(done, wait));
		}
}

/** What was typed in a document, and what is known of it. */
interface Typing {
	/** Names it, so that it is kept once. */
	op?: string;
	at: string;
	typed: string;
	/** The rest of the document. */
	rows: string[];
	why: string;
}

/** Typing in a document as Recovered text holds it, to be read into words later. */
export function typingOf(
	shelf: Shelf,
	ws: string,
	note: string,
	{ op, at, typed, rows, why }: Typing,
	replica?: Names
): Recovered {
	const names = namesFrom(ws, shelf, [], replica);
	return {
		user: shelf.user,
		ws,
		key: docKey(note),
		kind: 'note',
		name: names.nameOf('note', note),
		where: names.whereIs('note', note),
		at,
		why,
		parts: [],
		ops: op ? [op] : [],
		updates: [typed],
		fresh: true,
		rows
	};
}

/**
 * Keeps words that lost their place without being refused: the paragraph
 * they were typed in was deleted by someone else meanwhile. id names them,
 * and words kept once under an ID are not kept again while they are here.
 */
export async function keepWords(
	user: string,
	ws: string,
	note: string,
	words: { id: string; text: string; why: string },
	replica?: Names
): Promise<void> {
	if (!words.text.trim()) return;
	const shelf = await Shelf.of(user);
	const op = `words:${words.id}`;
	if (shelf.ops.has(op)) return;
	const names = namesFrom(ws, shelf, [], replica);
	await shelf.add([
		{
			user,
			ws,
			key: docKey(note),
			kind: 'note',
			name: names.nameOf('note', note),
			where: names.whereIs('note', note),
			at: new Date().toISOString(),
			why: words.why,
			parts: [{ label: 'Text', text: words.text }],
			ops: [op],
			updates: [],
			fresh: true
		}
	]);
}
