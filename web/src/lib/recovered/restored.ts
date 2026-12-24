// The server was restored from a backup, and what was written since is not on
// it. This device may still have that, in its copy of the notebook, which is
// about to be replaced by the server's: this finds the words only the device
// has and keeps them in Recovered text, before anything goes. What this person may
// not see any more is no exception to that for having been on the device: of it,
// only their own words are kept (held.ts). Loaded only when the server is found
// to be older than the copy.
import * as Y from 'yjs';
import { draftId, draftsOf, dropDrafts } from '../sync/commentDrafts';
import { local, type Pending } from '../sync/db';
import { fromBase64, merged, putIn, toBase64, type DocRow } from '../sync/docRows';
import type { Entity } from '../sync/entities';
import { isFrom } from '../sync/deviceClock';
import { Clock } from '../sync/hlc';
import { docKey } from '../sync/liveBody';
import { upgrade } from '../sync/outbox';
import { Replica, rowKey, type Op, type Row } from '../sync/replica.svelte';
import { epochTime, RESTORED_KEY } from '../owner';
import { toasts } from '../toasts.svelte';
import { askHeld, fateOf, newest, timeOf, type Fate, type Held } from './held';
import { pictureFile, wordsOf } from './drawings';
import {
	itemKey,
	sameItem,
	keep,
	lostFile,
	Shelf,
	typingOf,
	WRITTEN,
	type Names,
	type Refused
} from './keep';
import { asEdit } from './others';
import { toRecovered } from './show';
import { recoveredFor, type Recovered } from './store';

const WHY = 'The server was restored from a backup that does not have this.';
/** It does not tell which of the two. */
const GONE = 'What this belongs to is gone, or is no longer shared with you.';

export interface Before {
	user: string;
	ws: string;
	/** The device's copy, with its unsent edits in it. */
	replica: Replica;
	/** The server's rows now, or null when the notebook itself is gone: then nothing can be sent. */
	rows: Row[] | null;
	/** The server's epoch now. */
	epoch: string;
	/** The epoch the copy came with, and how far it had come. */
	was: string;
	seq: number;
	/** This device, as the clocks of what is written on it name it. */
	device: string;
	/** What the server says of the copy's rows, when it is not to be asked. */
	held?: Held | null;
}

/** How long it works before the page may do something else, in milliseconds. */
const AT_ONCE = 25;

const text = (v: unknown) => (typeof v === 'string' ? v : '');
/** What a note's rows hang off, besides the note, and what else must be there for one. */
const NEEDS: Record<string, Entity> = {
	note_id: 'note',
	thread_id: 'note_thread',
	drawing_id: 'note_drawing',
	from_id: 'drawing_shape',
	to_id: 'drawing_shape',
	file_id: 'file'
};
/** What says where the rest is, and so who may see it. */
const PLACES: Entity[] = ['subnotebook', 'note', 'note_template', 'dictionary_word'];
/** What stays when it is deleted, for whoever wants it back. */
const TRASHED: Entity[] = ['subnotebook', 'note', 'note_template'];
/** Looked at a drawing at a time. */
const DRAWN: Entity[] = ['note_drawing', 'drawing_shape'];
/** What a shape looks like, and says. */
const SHAPE = ['box', 'points', 'text', 'style', 'image_id', 'from_id', 'to_id'];

/** A template that every new notebook starts with, which nobody has changed. */
const isBuiltIn = (r: Row) =>
	r.entity === 'note_template' && Object.values(r.clocks).every((c) => c.endsWith('-0000-server'));

/**
 * Keeps the words of a device's copy that the server's does not have. It can be done
 * again, in another tab or after it was cut short, and keeps nothing twice. It changes
 * neither the copy nor the unsent edits: that is for the caller, after.
 */
export class Restored {
	/** Names what was kept, now or by another tab. Some may turn out to hold no words. */
	readonly ops: string[] = [];
	/** Unsent edits that are kept, and not to be sent. */
	readonly takenBack = new Map<string, Pending>();
	/** Notes that an editor may have open with words the server lacks. */
	readonly docs = new Set<string>();
	/** Files that waited to be uploaded to what is gone. */
	readonly pictures: string[] = [];
	/** Whether something was not kept, as it may not be this person's to see. */
	left = false;
	held: Held | null = null;

	readonly #now: Map<string, Row>;
	/** The server's rows of each note's document. */
	readonly #served = new Map<string, DocRow[]>();
	/** The clocks of what was not sent, by row. */
	readonly #waiting = new Map<string, Set<string>>();
	/** Each edit not sent, and which of them it was. */
	readonly #unsent = new Map<string, { edit: Pending; i: number }>();
	readonly #names: Names;
	#shelf!: Shelf;
	#begun = false;
	#until = 0;

	constructor(readonly b: Before) {
		this.#now = new Map((b.rows ?? []).map((r) => [rowKey(r.entity, r.id), r]));
		for (const r of b.rows ?? [])
			if (r.entity === 'note_update' && r.values.deleted_at == null) {
				const note = text(r.values.note_id);
				const rows = this.#served.get(note);
				if (rows) rows.push(asDocRow(r));
				else this.#served.set(note, [asDocRow(r)]);
			}
		this.#names = namedByMe(b.replica, b.device);
	}

	/**
	 * Keeps what is lost, given what was not sent yet. Called again it looks only at the
	 * edits that have come since, however large the notebook is: someone who goes on
	 * typing is not waited for.
	 */
	async take(unsent: Pending[]): Promise<void> {
		const { b } = this;
		const fresh: { edit: Pending; op: Op }[] = [];
		for (const edit of unsent) {
			if (this.#unsent.has(edit.op.opId)) continue;
			const op = upgrade(edit) ?? edit.op;
			this.#unsent.set(op.opId, { edit, i: this.#unsent.size });
			const key = rowKey(op.entity, op.id);
			let clocks = this.#waiting.get(key);
			if (!clocks) this.#waiting.set(key, (clocks = new Set()));
			clocks.add(op.hlc);
			fresh.push({ edit, op });
		}
		const first = !this.#begun;
		if (!first && !fresh.length) return;
		this.#until = performance.now() + AT_ONCE;
		const here = first ? [...b.replica.rows.values()] : [];
		if (first) {
			this.#shelf = await Shelf.of(b.user);
			this.held = b.held !== undefined ? b.held : await this.#ask(here);
			this.#begun = true;
			// A notebook they are in after all is not to be let go of.
			if (!b.rows && this.held?.notebook === 'open') return;
			await this.#rows(here);
		}
		await this.#edits(fresh, first);
		const of = (entity: Entity[], field: string) =>
			new Set(
				fresh
					.filter(({ op }) => entity.includes(op.entity))
					.map(({ op }) =>
						op.entity === 'note_drawing'
							? op.id
							: text((b.replica.get(op.entity, op.id)?.values ?? op.fields)[field])
					)
			);
		await this.#documents(
			first ? here : [...of(['note_update'], 'note_id')].flatMap((n) => b.replica.noteUpdates(n))
		);
		const drawn = first ? null : of(DRAWN, 'drawing_id');
		if (!drawn || drawn.size)
			await this.#drawings(drawn ? [...b.replica.rows.values()] : here, drawn);
		if (!first) return;
		await this.#comments();
		await this.#files();
	}

	/** Lets the page do what it has to, when this has worked for a while. */
	async #breathe() {
		if (performance.now() < this.#until) return;
		await new Promise<void>((go) => setTimeout(go));
		this.#until = performance.now() + AT_ONCE;
	}

	#ask(here: Row[]) {
		const { ws, was, seq } = this.b;
		const missing = here.filter(
			(r) => PLACES.includes(r.entity) && !this.#now.has(rowKey(r.entity, r.id)) && !this.#isNew(r)
		);
		return askHeld(ws, was, seq, missing);
	}

	/** Made here and never sent: it goes to the server as any new row does. */
	#isNew(r: Row) {
		const mine = this.#waiting.get(rowKey(r.entity, r.id));
		return !!this.b.rows && !!mine && Object.values(r.clocks).every((c) => mine.has(c));
	}

	/** On the server once, and gone from it since. */
	#isGone(entity: Entity, id: string) {
		const row = this.b.replica.get(entity, id);
		return !this.#now.has(rowKey(entity, id)) && !(row && this.#isNew(row));
	}

	/** What became of a row, or of the rest of a row that is there. */
	#fate(r: Row): Fate {
		if (this.#now.has(rowKey(r.entity, r.id))) return this.held?.behind ? 'deleted' : 'lost';
		return fateOf(r, this.b.replica, this.held, this.b.user);
	}

	/** Written by this person, as far as this device can tell. */
	#isMine(r: Row, name: string) {
		const clock = r.clocks[name];
		if (timeOf(clock) < (this.held?.since ?? 0)) return false;
		return (
			isFrom(clock, this.b.device) ||
			(r.entity === 'note_comment' && r.values.author_id === this.b.user)
		);
	}

	/**
	 * Whether an edit may still be sent. Not when what it changes, or is on, is gone.
	 * Nor when it says something in a place that is not the one it was said in: the note
	 * was moved since the backup, or its subnotebook made private, and others may read
	 * it where it is now.
	 */
	#maySend(op: Pick<Op, 'entity' | 'id' | 'fields'>): boolean {
		if (!this.b.rows || this.#isGone(op.entity, op.id)) return false;
		const v = { ...this.b.replica.get(op.entity, op.id)?.values, ...op.fields };
		for (const [field, entity] of Object.entries(NEEDS))
			if (text(v[field]) && this.#isGone(entity, text(v[field]))) return false;
		const says =
			!!v.note_id ||
			Object.keys(op.fields).some((f) => f === 'name' || f in (WRITTEN[op.entity]?.fields ?? {}));
		return !says || this.#isWhereItWas(op.entity, op.id, v);
	}

	#isWhereItWas(entity: Entity, id: string, v: Row['values']): boolean {
		const { replica, user } = this.b;
		let place = entity === 'subnotebook' ? id : text(v.subnotebook_id);
		const note = entity === 'note' ? id : text(v.note_id);
		if (note) {
			const here = replica.get('note', note);
			const there = this.#now.get(rowKey('note', note));
			if (!here) return false;
			if (there?.values.unfiled_by === user) return true;
			place = text(here.values.subnotebook_id);
			if (there && text(there.values.subnotebook_id) !== place) return false;
		}
		const there = this.#now.get(rowKey('subnotebook', place));
		const wasPrivate = replica.get('subnotebook', place)?.values.private === true;
		return !(wasPrivate && there && there.values.private !== true);
	}

	/** Whether the server does not have what a field says here, and will not be sent it. */
	#lacks(r: Row, name: string): boolean {
		const mine = r.clocks[name] ?? '';
		if (this.#waiting.get(rowKey(r.entity, r.id))?.has(mine))
			return !this.#maySend({ entity: r.entity, id: r.id, fields: { [name]: r.values[name] } });
		const there = this.#now.get(rowKey(r.entity, r.id));
		if (!there) return true;
		const theirs = there.clocks[name] ?? '';
		if (theirs === mine || JSON.stringify(there.values[name]) === JSON.stringify(r.values[name]))
			return false;
		// Changed later elsewhere, before the backup was made. Since the restore,
		// whoever changed it did not see what is here.
		return !(theirs > mine && timeOf(theirs) < epochTime(this.b.epoch));
	}

	/**
	 * What a list here holds that was sent before the edit to it that waits, and that the
	 * server lacks now. That edit is still sent, and says of it that it was there, so the
	 * server takes it for something that someone took out since. Null when no such edit waits.
	 */
	#sentOnce(r: Row, name: string): unknown[] | null {
		const now = r.values[name];
		const there = this.#now.get(rowKey(r.entity, r.id))?.values[name];
		const key = rowKey(r.entity, r.id);
		if (!Array.isArray(now) || !this.#waiting.get(key)?.has(r.clocks[name] ?? '')) return null;
		if (!this.#maySend({ entity: r.entity, id: r.id, fields: { [name]: now } })) return null;
		// The first that waits says what was sent.
		const first = [...this.#unsent.values()].find(
			({ edit: { op } }) => op.entity === r.entity && op.id === r.id && name in op.fields
		);
		const was = first?.edit.op.was?.[name];
		if (!Array.isArray(was)) return null;
		const [before, theirs] = [was, Array.isArray(there) ? there : []].map(
			(list) => new Map(list.map((x: unknown) => [itemKey(x), x]))
		);
		// One that a waiting edit changed goes with that edit.
		return now.filter((x) => {
			const key = itemKey(x);
			return before.has(key) && sameItem(x, before.get(key)) && !sameItem(x, theirs.get(key));
		});
	}

	/** Puts these in Recovered text, a few at a time. */
	async #keep(lost: Refused[]) {
		const { user, ws, replica } = this.b;
		for (const why of [WHY, GONE]) {
			const some = lost.filter((l) => l.why === why);
			for (let i = 0; i < some.length; i += 100) {
				await keep(
					user,
					ws,
					some.slice(i, i + 100),
					why === WHY ? replica : this.#names,
					this.#shelf
				);
				await this.#breathe();
			}
		}
		for (const l of lost) this.ops.push(l.op.opId);
	}

	/** What is written in fields. */
	async #rows(here: Row[]) {
		const lost: Refused[] = [];
		for (const r of here) {
			await this.#breathe();
			const names =
				r.entity === 'note_field'
					? ['value', ...(r.values.field_id ? [] : ['name'])]
					: Object.keys(WRITTEN[r.entity]?.fields ?? {});
			if (!names.length || DRAWN.includes(r.entity) || this.#isNew(r) || isBuiltIn(r)) continue;
			if (r.values.deleted_at != null && !TRASHED.includes(r.entity)) continue;
			const what = this.#fate(r);
			const waits = this.#waiting.get(rowKey(r.entity, r.id));
			const fields: Row['values'] = {};
			for (const name of names) {
				if (!r.values[name]) continue;
				const sent = this.#sentOnce(r, name);
				if (sent?.length && (what === 'lost' || this.#isMine(r, name))) fields[name] = sent;
				if (sent || !this.#lacks(r, name)) continue;
				// The text comes from its document, where there is one.
				if (name === 'body' && r.entity === 'note' && this.b.replica.noteUpdates(r.id).length)
					continue;
				// What was not sent is in its own edit (#edits), but for a row kept whole.
				const isWhole = what === 'lost' && !this.#now.has(rowKey(r.entity, r.id));
				if (!isWhole && waits?.has(r.clocks[name])) continue;
				if (what === 'lost' || this.#isMine(r, name)) fields[name] = r.values[name];
				else if (what === 'closed') this.left = true;
			}
			if (Object.keys(fields).length)
				lost.push({ op: asOp(r, fields), why: what === 'closed' ? GONE : WHY });
		}
		await this.#keep(lost);
	}

	/** What was not sent, and is not to be. */
	async #edits(fresh: { edit: Pending; op: Op }[], first: boolean) {
		const lost: Refused[] = [];
		for (const { edit, op } of fresh) {
			// Typing is judged by what it builds on (#documents).
			if (op.entity === 'note_update' || this.#maySend(op)) continue;
			this.takenBack.set(op.opId, edit);
			if (DRAWN.includes(op.entity)) continue;
			const row = this.b.replica.get(op.entity, op.id);
			const what = row ? this.#fate(row) : 'closed';
			// Kept with the rest of its row.
			if (first && what === 'lost' && this.#isGone(op.entity, op.id)) continue;
			lost.push({ op, why: what === 'closed' ? GONE : WHY });
		}
		await this.#keep(lost);
	}

	/** What is typed in notes. */
	async #documents(rows: Row[]) {
		const { ws, epoch, replica } = this.b;
		let typings: Recovered[] = [];
		for (const doc of this.#docsOf(rows)) {
			if (performance.now() >= this.#until) {
				await this.#shelf.add(typings);
				typings = [];
				await this.#breathe();
			}
			const { id } = doc;
			const note = replica.get('note', id);
			const isGone = this.#isGone('note', id);
			const what: Fate = !isGone ? 'lost' : note ? this.#fate(note) : 'closed';
			const goes =
				!!this.b.rows && !isGone && this.#isWhereItWas('note_update', '', { note_id: id });
			const own = what === 'lost' ? null : await this.#ownOf(doc);
			if (own?.left && what === 'closed') this.left = true;
			const { typed, builds, base } = own ?? onlyHere(doc, !goes);
			for (const op of builds) this.takenBack.set(op, this.#unsent.get(op)!.edit);
			const kept = [...doc.lacks, ...doc.unsent.filter((r) => builds.has(r.op))];
			if (!kept.length) continue;
			this.docs.add(id);
			if (!typed) continue;
			const last = kept
				.map((r) => r.at)
				.sort()
				.at(-1)!;
			const at = new Date(timeOf(last) || Date.now()).toISOString();
			const op = `restored:${epoch}:${docKey(id)}:${last}`;
			const why = what === 'closed' ? GONE : WHY;
			const names = what === 'closed' ? this.#names : replica;
			typings.push(typingOf(this.#shelf, ws, id, { op, at, typed, rows: base, why }, names));
			this.ops.push(op);
		}
		await this.#shelf.add(typings);
	}

	/** The documents, of these rows, that are not the same here and on the server. */
	#docsOf(rows: Row[]): Doc[] {
		const sent = new Map<string, { op: string; i: number }>();
		for (const { edit, i } of this.#unsent.values())
			if (edit.op.entity === 'note_update') sent.set(edit.op.id, { op: edit.op.opId, i });
		const out = new Map<string, Doc>();
		for (const row of rows) {
			if (row.entity !== 'note_update' || row.values.deleted_at != null) continue;
			const id = text(row.values.note_id);
			if (!id || this.#now.has(rowKey('note_update', row.id))) continue;
			let doc = out.get(id);
			if (!doc)
				out.set(id, (doc = { id, there: this.#served.get(id) ?? [], lacks: [], unsent: [] }));
			const at = newest(row.clocks);
			const waits = sent.get(row.id);
			if (waits) doc.unsent.push({ ...asDocRow(row), at, ...waits });
			else doc.lacks.push({ ...asDocRow(row), at });
		}
		for (const doc of out.values()) doc.unsent.sort((x, y) => x.i - y.i);
		return [...out.values()];
	}

	/**
	 * What this person typed in a note that may not be theirs to read any more: what
	 * was not sent yet, and what they typed on this device since the backup. Nothing of
	 * what stands around it goes along, so it can lack the shape it had.
	 */
	async #ownOf(doc: Doc) {
		const { ws, device } = this.b;
		const since = this.held?.since ?? 0;
		const note = await local.written.get([ws, doc.id]).catch(() => undefined);
		const clients = new Set(note?.clients);
		const mine = doc.lacks.filter((r) => isFrom(r.at, device));
		for (const row of [...mine, ...doc.unsent])
			for (const s of structsOf(row)) clients.add(s.id.client);
		const builds = new Set(doc.unsent.map((r) => r.op));
		const others = new Map<number, number>();
		const all = merged([...doc.lacks, ...doc.unsent]);
		for (const s of all ? structsOf(all) : [])
			if (!clients.has(s.id.client))
				others.set(s.id.client, Math.max(others.get(s.id.client) ?? 0, s.id.clock + s.length));
		const says = (row: DocRow) =>
			structsOf(row).some((s) => !clients.has(s.id.client) && isWords(s));
		// A row that the server merged from several has a clock of its own.
		const some = merged([...doc.lacks.filter((r) => timeOf(r.at) >= since), ...doc.unsent]);
		const typed = some && Y.diffUpdate(some, Y.encodeStateVector(others));
		return {
			typed: typed && structsOf(typed).some(isWords) ? toBase64(typed) : null,
			builds,
			base: [] as string[],
			left: doc.lacks.some(says)
		};
	}

	/** Drawings that say or show here what the server's do not: their words, and a picture. */
	async #drawings(rows: Row[], which: Set<string> | null) {
		const found = new Map<string, { row?: Row; shapes: Row[] }>();
		for (const r of rows) {
			if (!DRAWN.includes(r.entity) || r.values.deleted_at != null) continue;
			const id = r.entity === 'note_drawing' ? r.id : text(r.values.drawing_id);
			if (which && !which.has(id)) continue;
			let drawing = found.get(id);
			if (!drawing) found.set(id, (drawing = { shapes: [] }));
			if (r.entity === 'note_drawing') drawing.row = r;
			else drawing.shapes.push(r);
		}
		const lost: Refused[] = [];
		for (const [id, { row, shapes }] of found) {
			await this.#breathe();
			const lacking = shapes.filter((s) => SHAPE.some((f) => this.#lacks(s, f)));
			const isNamed = !!row && this.#lacks(row, 'name') && !!text(row.values.name).trim();
			if (!lacking.length && !isNamed) continue;
			const what = this.#fate(row ?? shapes[0]);
			const theirs = (r: Row, name: string) => what !== 'lost' && !this.#isMine(r, name);
			const said = lacking.filter((s) => text(s.values.text).trim());
			const seen =
				what === 'lost' ? shapes : lacking.filter((s) => SHAPE.every((f) => !theirs(s, f)));
			if (
				what === 'closed' &&
				(seen.length < lacking.length || said.some((s) => theirs(s, 'text')))
			)
				this.left = true;
			const fields: Row['values'] = {
				note_id: (row ?? shapes[0]).values.note_id,
				name: row && !theirs(row, 'name') ? row.values.name : '',
				text: wordsOf(said.filter((s) => !theirs(s, 'text')))
			};
			const changed = isNamed ? [row, ...lacking] : lacking;
			const at = changed
				.map((r) => newest(r.clocks))
				.sort()
				.at(-1)!;
			const name = text(fields.name);
			const file = await pictureFile(this.b.ws, seen, name).catch(() => undefined);
			if (!fields.text && !name && !file) continue;
			lost.push({
				op: {
					opId: `restored:note_drawing:${id}:${at}`,
					entity: 'note_drawing',
					id,
					hlc: at,
					fields
				},
				why: what === 'closed' ? GONE : WHY,
				...(file ? { file } : {})
			});
		}
		await this.#keep(lost);
	}

	/** Comments not posted yet, on what is gone. */
	async #comments() {
		const { user, ws, replica } = this.b;
		const gone = draftsOf(user).filter((d) => {
			if (d.ws !== ws) return false;
			const [on, id] = d.on.split(':');
			return (
				this.#isGone('note', d.note) ||
				(on === 'reply' && this.#isGone('note_thread', id)) ||
				(on === 'edit' && this.#isGone('note_comment', id))
			);
		});
		if (!gone.length) return;
		await this.#keep(
			gone.map((d) => {
				const note = replica.get('note', d.note);
				return asEdit(d, note && this.#fate(note) !== 'closed' ? WHY : GONE);
			})
		);
		const ids = new Set(gone.map(draftId));
		dropDrafts((d) => d.user === user && ids.has(draftId(d)));
	}

	/** Files not uploaded yet, for what is gone. */
	async #files() {
		const { ws, replica, rows } = this.b;
		const waiting = local.pictures.where('ws').equals(ws);
		for (const id of await waiting.primaryKeys().catch(() => [])) {
			const p = await local.pictures.get(id);
			if (!p || (p.user && p.user !== this.b.user)) continue;
			const entity = p.note ? 'note' : 'subnotebook';
			const on = replica.get(entity, p.note || p.subnotebook);
			// What an import has still to write is not gone.
			if (rows && !on) continue;
			const stays =
				on &&
				!this.#isGone(entity, on.id) &&
				!(p.folder && replica.get('folder', p.folder) && this.#isGone('folder', p.folder)) &&
				this.#isWhereItWas(entity, on.id, on.values);
			if (stays) continue;
			const why = on && this.#fate(on) === 'closed' ? GONE : WHY;
			await this.#keep([lostFile(p, why)]);
			this.pictures.push(id);
		}
	}
}

/**
 * The copy as it says what things are called where they may not be this person's to
 * see: what others called them is among what others wrote. A note with no title is
 * called by its text, which the server writes.
 */
function namedByMe(replica: Replica, device: string): Names {
	return {
		get(entity, id) {
			const row = replica.get(entity, id);
			if (!row) return undefined;
			const values = { ...row.values };
			for (const name of ['name', 'title', 'body'])
				if (!isFrom(row.clocks[name], device)) delete values[name];
			return { ...row, values };
		},
		noteUpdates: () => [],
		gone: new Map(),
		rows: new Map()
	};
}

/** An edit that would write these fields, for keep(), named so that it is kept once. */
function asOp(row: Row, fields: Row['values']): Op {
	const hlc = newest(row.clocks);
	const { entity, id } = row;
	return { opId: `restored:${entity}:${id}:${hlc}`, entity, id, hlc, fields };
}

interface Doc {
	/** The note's. */
	id: string;
	/** The server's rows. */
	there: DocRow[];
	/** Rows that were sent once, which the server lacks, each with its clock. */
	lacks: (DocRow & { at: string })[];
	/** Rows not sent yet, in the order they were typed, and the edits they are in. */
	unsent: (DocRow & { at: string; op: string; i: number })[];
}

const asDocRow = (r: Pick<Row, 'id' | 'values'>): DocRow => ({
	id: r.id,
	data: text(r.values.data)
});

/**
 * What of a note only this device has: as one update, and as the unsent edits that
 * are in it. Those build on what the server lacks, or `none` is to be sent. `base` is
 * what the server will have without them.
 */
function onlyHere(doc: Doc, none: boolean) {
	const has = new Y.Doc();
	putIn(has, doc.there, null);
	const known = new Map<number, number>(Y.decodeStateVector(Y.encodeStateVector(has)));
	has.destroy();
	const builds = new Set<string>();
	const base = doc.there.map((r) => r.data);
	const only: DocRow[] = [...doc.lacks];
	for (const row of doc.unsent) {
		if (!none && standsOn(known, row.data)) base.push(row.data);
		else {
			builds.add(row.op);
			only.push(row);
		}
	}
	// Rows that the server merged into one say again what it has already.
	const all = merged(only);
	const update = all && Y.diffUpdate(all, Y.encodeStateVector(known));
	const words = update && structsOf(update).some(isWords);
	return { typed: words ? toBase64(update) : null, builds, base };
}

type Struct = ReturnType<typeof Y.decodeUpdate>['structs'][number];
const isWords = (s: Struct) => s instanceof Y.Item && s.content instanceof Y.ContentString;

/** What an update brings. Nothing, for one that can't be read. */
function structsOf(update: Uint8Array | DocRow): Struct[] {
	try {
		const bytes = update instanceof Uint8Array ? update : fromBase64(update.data);
		return Y.decodeUpdate(bytes).structs.filter((s) => !(s instanceof Y.Skip));
	} catch {
		return [];
	}
}

/**
 * Whether everything a row builds on is in a document that has what `known` says,
 * which then has the row's too. The server refuses any other (ydoc.ReadAdding).
 */
function standsOn(known: Map<number, number>, data: string): boolean {
	const after = new Map(known);
	let read: ReturnType<typeof Y.decodeUpdate>;
	try {
		read = Y.decodeUpdate(fromBase64(data));
	} catch {
		// The server says what is wrong with it.
		return true;
	}
	for (const s of read.structs) {
		if (s instanceof Y.Skip) return false;
		const end = after.get(s.id.client) ?? 0;
		if (s.id.clock > end) return false;
		after.set(s.id.client, Math.max(end, s.id.clock + s.length));
	}
	const has = (id: unknown) => !(id instanceof Y.ID) || id.clock < (after.get(id.client) ?? 0);
	for (const s of read.structs)
		if (s instanceof Y.Item && ![s.origin, s.rightOrigin, s.parent].every(has)) return false;
	for (const [client, ranges] of read.ds.clients)
		if (ranges.some((r) => r.clock + r.len > (after.get(client) ?? 0))) return false;
	for (const [client, end] of after) known.set(client, end);
	return true;
}

/**
 * Keeps, for someone whose copy waits here, what they wrote themselves, as someone
 * else is about to use this browser. Only they can be asked about what they may see,
 * and they are not here, so none of the rest is kept. Says whether there was any.
 */
export async function keepForLater(
	user: string,
	epoch: string,
	device: string,
	unsent: Pending[]
): Promise<boolean> {
	const copies = await local.meta.toArray();
	const drafts = draftsOf(user).map((d) => d.ws);
	let any = false;
	for (const ws of new Set([...copies.map((m) => m.ws), ...unsent.map((p) => p.ws), ...drafts])) {
		const meta = copies.find((m) => m.ws === ws);
		const was = meta?.epoch ?? meta?.was ?? '';
		// When the backup is from is no secret to anyone signed in.
		const says = await askHeld(ws, was, 0, []).catch(() => null);
		const replica = new Replica(ws, new Clock(device));
		replica.replaceAll(await local.rows.where('ws').equals(ws).toArray());
		const held: Held = {
			notebook: 'closed',
			members: false,
			behind: false,
			closed: new Set(),
			since: says?.since ?? 0
		};
		const found = new Restored({ user, ws, replica, rows: null, epoch, was, seq: 0, device, held });
		await found.take(unsent.filter((p) => p.ws === ws));
		any ||= found.ops.length > 0;
	}
	return any;
}

let telling: ReturnType<typeof setTimeout> | undefined;
/** What was found of the restore that is being told of. */
let found = { epoch: '', ops: [] as string[], kept: false, left: false };
let told: number | undefined;
let working: number | undefined;

/** How long a message has to be there to have been seen, in milliseconds. */
const SEEN = 5000;

/** Says that it is at work, when that takes a while. Returns what ends it. */
export function sayWorking(): () => void {
	const soon = setTimeout(() => {
		working ??= toasts.show(
			'The server was restored from an earlier backup. Newer writing on this device is being put in Recovered text. You can go on working.',
			{ sticky: true }
		);
	}, 700);
	return () => {
		clearTimeout(soon);
		if (working !== undefined) toasts.dismiss(working);
		working = undefined;
	};
}

/**
 * Says that the server was restored, once for all of a person's notebooks, and where
 * to look. What was kept may hold no words, or be read already. The device notes that
 * it is to be said, so that a page that closes first leaves it to the next one.
 */
export function sayRestored(
	user: string,
	epoch: string,
	{ ops, left }: { ops: string[]; left: boolean }
) {
	if (found.epoch !== epoch) found = { epoch, ops: [], kept: false, left: false };
	found.ops.push(...ops);
	found.left ||= left;
	note({ user, left: found.left });
	clearTimeout(telling);
	telling = setTimeout(async () => {
		const ours = new Set(found.ops);
		found.ops = [];
		if (ours.size)
			found.kept = (await isKept(user, (r) => r.ops.some((op) => ours.has(op)))) || found.kept;
		tell(found);
	}, 300);
}

/** Says what a page that closed too soon was about to. */
export async function sayAgain(user: string) {
	const noted = read();
	if (noted?.user !== user) return;
	tell({ kept: await isKept(user, (r) => r.why === WHY || r.why === GONE), left: noted.left });
}

/** Whether there is something like it in Recovered text, once what is new in it is read. */
async function isKept(user: string, like: (r: Recovered) => boolean): Promise<boolean> {
	try {
		await (await import('./read')).readFresh(user);
		return (await recoveredFor(user)).some(like);
	} catch (err) {
		console.warn('Preston: recovered text waits for the list to read it:', err);
		return true;
	}
}

function tell({ kept, left }: { kept: boolean; left: boolean }) {
	const message = [
		'The server was restored from an earlier backup.',
		kept
			? 'Newer writing that was still on this device is kept in Recovered text.'
			: 'Changes made since then may be missing.',
		left && 'What others wrote is left out where it may no longer be shared with you.'
	]
		.filter(Boolean)
		.join(' ');
	setTimeout(() => note(null), SEEN);
	if (toasts.items.some((t) => t.id === told && t.message === message)) return;
	if (told !== undefined) toasts.dismiss(told);
	told = toasts.show(message, {
		tone: kept ? 'error' : 'info',
		sticky: true,
		closable: true,
		action: kept ? toRecovered : undefined
	});
}

interface Noted {
	user: string;
	left: boolean;
}

function note(v: Noted | null) {
	try {
		if (v) localStorage.setItem(RESTORED_KEY, JSON.stringify(v));
		else localStorage.removeItem(RESTORED_KEY);
	} catch {
		// Then only this page can say it.
	}
}

function read(): Noted | null {
	try {
		return JSON.parse(localStorage.getItem(RESTORED_KEY) ?? 'null');
	} catch {
		return null;
	}
}
