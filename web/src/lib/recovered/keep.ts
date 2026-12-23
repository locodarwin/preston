// Keeps the writing in edits that are about to be taken back, before they
// are. Loaded with the engine, so it is small and reads no live document:
// read.ts does that afterward, and can be tried again if it fails.
import { noteName } from '../noteName';
import type { Entity, Values } from '../sync/entities';
import { docKey } from '../sync/liveBody';
import type { Op, Replica } from '../sync/replica.svelte';
import { recoveredDB, type Part, type Recovered, type RecoveredKind } from './store';

/** The fields a person writes in, and what each is called. */
const WRITTEN: Partial<Record<Entity, { kind: RecoveredKind; fields: Record<string, string> }>> = {
	project: { kind: 'project', fields: { name: 'Name', description: 'Description' } },
	page: { kind: 'page', fields: { title: 'Title', aliases: 'Other names', body: 'Text' } },
	page_template: { kind: 'template', fields: { name: 'Name', fields: 'Fields', body: 'Text' } },
	dictionary_word: { kind: 'word', fields: { word: 'Word' } },
	page_comment: { kind: 'comment', fields: { body: 'Comment' } },
	drawing_shape: { kind: 'drawing', fields: { text: 'Text' } }
};

export const NO_REASON = 'The server gave no reason.';

export interface Refused {
	op: Op;
	/** The server's words, or empty when it gave none. */
	why: string;
}

/** The page an op types in, or null for any other edit. */
export function typingIn(op: Op, replica?: Replica): string | null {
	return op.entity === 'page_update' ? pageOf(op, replica) : null;
}

/** The page an edit is to, or to something on. An edit of a row there already does not say, but the row does. */
export function pageOf(op: Op, replica?: Replica): string | null {
	if (op.entity === 'page') return op.id;
	const id = op.fields.page_id ?? replica?.get(op.entity, op.id)?.values.page_id;
	return typeof id === 'string' && id ? id : null;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** What a field holds, as words: a list's items, and a template's fields by their names. */
const wordsIn = (v: unknown): string =>
	Array.isArray(v)
		? v
				.map((x) => str(x) || str((x as Values | null)?.name))
				.filter(Boolean)
				.join(', ')
		: str(v);

/** When an edit was made: its clock starts with the time. */
const madeAt = (op: Op) => new Date(Number(op.hlc.slice(0, 13)) || Date.now()).toISOString();

/** What has a name of its own. */
type Named = 'project' | 'page' | 'template';

/** What things were called and where they were, from the replica or what was kept before. */
function namesFrom(ws: string, had: Recovered[], refused: Refused[], replica?: Replica) {
	// What a row held here, or, once its own creation was taken back, what was kept of it.
	const valuesOf = (entity: Entity, id: string): Values | undefined =>
		replica?.get(entity, id)?.values ??
		(entity === 'page' ? replica?.gone.get(id)?.values : undefined) ??
		refused.find((r) => r.op.entity === entity && r.op.id === id)?.op.fields;
	const nameOf = (kind: Named, id: string): string => {
		const v = valuesOf(kind === 'template' ? 'page_template' : kind, id);
		if (!v) return had.findLast((r) => r.ws === ws && r.key === `${kind}:${id}`)?.name ?? '';
		return kind === 'page' ? noteName(str(v.title), str(v.body)) : str(v.name).trim();
	};
	/** The project a page is in, or that it was in this person's Unfiled. */
	const whereIs = (kind: RecoveredKind, id: string): string => {
		if (kind !== 'page') return '';
		const v = valuesOf(kind, id);
		if (!v) return had.findLast((r) => r.ws === ws && r.key === `${kind}:${id}`)?.where ?? '';
		const project = str(v.project_id);
		return project ? nameOf('project', project) : v.unfiled_by ? 'Unfiled' : '';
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
	replica?: Replica
): Promise<number> {
	const had = await recoveredDB.texts.where('user').equals(user).toArray();
	const known = new Set(had.flatMap((r) => r.ops));
	const made = new Map<string, Recovered>();

	const { valuesOf, nameOf, whereIs } = namesFrom(ws, had, refused, replica);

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
				at: madeAt(r.op),
				why: r.why || NO_REASON,
				parts: [],
				ops: [],
				updates: [],
				fresh: true
			};
			made.set(key, e);
		}
		e.ops.push(r.op.opId);
		const at = madeAt(r.op);
		if (at > e.at) e.at = at;
		return e;
	};

	for (const r of refused) {
		const { op } = r;
		if (known.has(op.opId)) continue;
		const page = typingIn(op, replica);
		if (page) {
			const data = str(op.fields.data);
			if (!data) continue;
			const e = entry('page', page, nameOf('page', page), whereIs('page', page), r);
			e.updates.push(data);
			e.rows ??= rowsOf(page, replica, refused);
			continue;
		}
		// What is on a page is found by the page.
		const on = str(valuesOf(op.entity, op.id)?.page_id);
		if (op.entity === 'page_field') {
			const part = fieldPart(op, valuesOf(op.entity, op.id), nameOf);
			if (part && on) put(entry('page', on, nameOf('page', on), whereIs('page', on), r), [part]);
			continue;
		}
		const written = WRITTEN[op.entity];
		if (!written) continue;
		const parts: Part[] = [];
		for (const [field, label] of Object.entries(written.fields)) {
			const text = wordsIn(op.fields[field]);
			if (text.trim()) parts.push({ label, text });
		}
		if (!parts.length) continue;
		const { kind } = written;
		const name =
			kind === 'comment' || kind === 'drawing'
				? on && nameOf('page', on)
				: kind === 'word'
					? ''
					: nameOf(kind, op.id);
		put(entry(kind, op.id, name, whereIs(kind, op.id), r), parts);
	}
	if (made.size) await recoveredDB.texts.bulkAdd([...made.values()]);
	return made.size;
}

/** What was written in a field of a page, under the field's name; a link by the page's name. */
function fieldPart(
	op: Op,
	field: Values | undefined,
	nameOf: (kind: Named, id: string) => string
): Part | null {
	const value = str(op.fields.value);
	// A picture is a file, which is still on the page.
	if (!value.trim() || field?.kind === 'picture') return null;
	const text = field?.kind === 'link' ? nameOf('page', value) : value;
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
function rowsOf(page: string, replica?: Replica, refused: Refused[] = []): string[] {
	const out = new Set(refused.map((r) => r.op.id));
	return (replica?.pageUpdates(page) ?? [])
		.filter((r) => !out.has(r.id))
		.map((r) => str(r.values.data));
}

/** Keeps typing not sent yet in a document whose earlier typing was refused. */
export async function keepTyping(
	user: string,
	ws: string,
	page: string,
	data: string,
	replica?: Replica
): Promise<void> {
	const had = await recoveredDB.texts.where('user').equals(user).toArray();
	const names = namesFrom(ws, had, [], replica);
	await recoveredDB.texts.add({
		user,
		ws,
		key: docKey(page),
		kind: 'page',
		name: names.nameOf('page', page),
		where: names.whereIs('page', page),
		at: new Date().toISOString(),
		why: '',
		parts: [],
		ops: [],
		updates: [data],
		fresh: true,
		rows: rowsOf(page, replica)
	});
}

/**
 * Keeps words that lost their place without being refused: the paragraph
 * they were typed in was deleted by someone else meanwhile. id names them,
 * and words kept once under an ID are not kept again while they are here.
 */
export async function keepWords(
	user: string,
	ws: string,
	page: string,
	words: { id: string; text: string; why: string },
	replica?: Replica
): Promise<void> {
	if (!words.text.trim()) return;
	await recoveredDB.transaction('rw', recoveredDB.texts, async () => {
		const had = await recoveredDB.texts.where('user').equals(user).toArray();
		const op = `words:${words.id}`;
		if (had.some((r) => r.ws === ws && r.ops.includes(op))) return;
		const names = namesFrom(ws, had, [], replica);
		await recoveredDB.texts.add({
			user,
			ws,
			key: docKey(page),
			kind: 'page',
			name: names.nameOf('page', page),
			where: names.whereIs('page', page),
			at: new Date().toISOString(),
			why: words.why,
			parts: [{ label: 'Text', text: words.text }],
			ops: [op],
			updates: [],
			fresh: true
		});
	});
}

/**
 * Keeps the pages whose text here is newer than in the copy of a server that
 * was put back from a backup, before that copy takes the place of this one.
 * Says how many.
 */
export async function keepNewer(
	user: string,
	ws: string,
	epoch: string,
	copy: { entity: string; id: string; fields: Values; clocks: Record<string, string> }[],
	replica: Replica
): Promise<number> {
	const there = new Map(copy.filter((r) => r.entity === 'page').map((r) => [r.id, r]));
	const had = await recoveredDB.texts.where('user').equals(user).toArray();
	const known = new Set(had.flatMap((r) => r.ops));
	const names = namesFrom(ws, had, [], replica);
	const kept: Recovered[] = [];
	for (const row of replica.rows.values()) {
		if (row.entity !== 'page' || row.values.deleted_at != null) continue;
		const now = there.get(row.id);
		const parts = [
			{ field: 'title', label: 'Title' },
			{ field: 'body', label: 'Text' }
		].flatMap(({ field, label }) => {
			const text = str(row.values[field]);
			const newer = (row.clocks[field] ?? '') > (now?.clocks[field] ?? '');
			return newer && text.trim() && text !== str(now?.fields[field]) ? [{ label, text }] : [];
		});
		const op = `restored:${epoch}:${row.id}`;
		if (!parts.length || known.has(op)) continue;
		kept.push({
			user,
			ws,
			key: docKey(row.id),
			kind: 'page',
			name: names.nameOf('page', row.id),
			where: names.whereIs('page', row.id),
			at: new Date().toISOString(),
			why: 'The server was put back to a copy older than this.',
			parts,
			ops: [op],
			updates: [],
			fresh: true
		});
	}
	if (kept.length) await recoveredDB.texts.bulkAdd(kept);
	return kept.length;
}
