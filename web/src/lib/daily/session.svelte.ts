// One day while it is on the screen: known by its ID from the start, and made at the first
// letter, tag, filled-in field, picture or other thing in it or on it. Left with nothing in
// it but what its template gave, it leaves nothing behind.
import { freshNote } from '../components/notes/fresh.svelte';
import { preferences } from '../preferences.svelte';
import { session } from '../session.svelte';
import { keyAfter } from '../sync/data';
import { letGoOfBlank } from '../sync/blankNotes';
import { rightNow } from '../sync/deviceClock';
import { engine } from '../sync/engine.svelte';
import type { Note, NoteField, NoteTemplate } from '../sync/entities';
import { addFields } from '../sync/notes';
import { saveTyping } from '../sync/openTexts';
import { makeNote, notMadeYet } from '../sync/unmade';
import { noteFieldId } from '../sync/workedids';
import { uuid } from '../uuid';
import { DAILY_NAME } from './ids';
import { isUntouched, seedOf } from './start';
import { dailyHome, hasHome } from './where';

/** What is so of a day: it can be written in, it has a note, or what it needs is in the trash. */
export type DayState = 'unmade' | 'there' | 'trash' | 'home in trash';

const me = () => engine.user ?? session.user?.id ?? '';

/** The template that new days start from in a notebook, if one is chosen and still there. */
export function dayTemplate(ws: string): NoteTemplate | undefined {
	return engine.replica(ws)?.template(preferences.current.dailyTemplates[ws] ?? null);
}

export class DaySession {
	readonly #at = rightNow();
	#over: (() => void) | undefined;

	constructor(
		readonly ws: string,
		readonly day: string,
		/** Its note's ID (noteOfDay). */
		readonly id: string
	) {}

	get #row(): Note | undefined {
		return engine.replica(this.ws)?.note(this.id);
	}

	/** Its note, once it is made. */
	get made(): Note | undefined {
		const note = this.#row;
		return note && !note.deletedAt && engine.replica(this.ws)?.isLive(note.id) ? note : undefined;
	}

	/** Reads the rows of a note in the trash, so ask it once. */
	get state(): DayState {
		const { ws } = this;
		if (this.made) return 'there';
		const note = this.#row;
		if (note?.deletedAt && !isUntouched(ws, note)) return 'trash';
		return this.trashedHome ? 'home in trash' : 'unmade';
	}

	/** Since when its note is in the trash. */
	get trashed(): string | null {
		return this.#row?.deletedAt ?? null;
	}

	/** The subnotebook in the trash that has to come back first: the one its note is in, or is to be in. */
	get trashedHome(): string | null {
		const replica = engine.replica(this.ws);
		const note = this.#row;
		const own = note && !note.deletedAt ? note.subnotebookId : null;
		const id = own ?? (hasHome() ? dailyHome(this.ws).id : null);
		return id && replica?.anySubnotebook(id)?.deletedAt ? id : null;
	}

	/**
	 * What it starts from, until it is made. One that was let go has started already: it comes
	 * back as it was, and not with what another template says too.
	 */
	get template(): NoteTemplate | undefined {
		return this.#row ? undefined : dayTemplate(this.ws);
	}
	/** The template's text, which shows and is not in the note yet. */
	get begin(): string | null {
		return this.made ? null : seedOf(this.template?.body ?? '');
	}
	/** The template's fields, which show and are not on the note yet. */
	get fields(): NoteField[] {
		if (this.#row) return engine.replica(this.ws)?.noteFields(this.id) ?? [];
		return (this.template?.fields ?? []).map((f, i) => ({
			...{ id: noteFieldId(this.id, f.id), noteId: this.id, fieldId: f.id },
			...{ name: f.name, kind: f.kind, value: '', sortKey: String(i).padStart(4, '0') }
		}));
	}

	/** The note, or how it would be. */
	get note(): Note {
		if (this.made) return this.made;
		if (this.#row) return { ...this.#row, deletedAt: null };
		const { home } = dailyHome(this.ws);
		const inHome = hasHome();
		return {
			id: this.id,
			subnotebookId: inHome ? (home?.id ?? null) : null,
			unfiledBy: inHome ? null : me(),
			parentId: null,
			createdBy: me(),
			createdAt: this.#at,
			day: this.day,
			templateId: this.template?.id ?? null,
			title: '',
			body: '',
			aliases: [],
			tags: this.template?.tags ?? [],
			pictureId: null,
			icon: '',
			pinnedAt: null,
			archivedAt: null,
			sortKey: '',
			deletedAt: null,
			lockedBy: null,
			lockedAt: null
		};
	}

	/**
	 * Has the engine make it before the first edit of it, for as long as it isn't there. For an
	 * effect: another device can make it, and it can go to the trash.
	 */
	follow() {
		if (this.state !== 'unmade') return this.#rest();
		const fields = (this.template?.fields ?? []).map((f) => noteFieldId(this.id, f.id));
		this.#rest();
		this.#over = notMadeYet(this.id, () => this.#make(), fields);
	}
	#rest() {
		this.#over?.();
		this.#over = undefined;
	}

	/** Makes it, for what needs it to be there. */
	make() {
		makeNote(this.id);
	}

	/**
	 * The rows of a new day. Another device may be making the same ones: how they start goes
	 * under the earliest clock, so that whatever was done to them there wins, and that they
	 * are there under one of now.
	 */
	#make() {
		const { ws, id, day, template } = this;
		const replica = engine.replica(ws);
		if (!replica) return;
		const begin = this.begin;
		const starts = { starts: true, undoable: false };
		const once = { undoable: false };
		void engine.together(
			ws,
			() => {
				const { id: homeId, home } = dailyHome(ws);
				const inHome = hasHome();
				if (inHome && !home) {
					const sort_key = keyAfter(replica.subnotebooks());
					const first = { name: DAILY_NAME, color: 'blue', sort_key };
					void engine.mutate(ws, 'subnotebook', homeId, first, starts);
					void engine.mutate(ws, 'subnotebook', homeId, { deleted_at: null }, once);
				}
				if (!replica.get('note', id)) {
					const place = inHome ? homeId : null;
					const first = {
						subnotebook_id: place,
						unfiled_by: inHome ? null : me(),
						parent_id: null,
						created_by: me(),
						day,
						title: '',
						...(template ? { template_id: template.id } : {}),
						...(template?.tags.length ? { tags: template.tags } : {}),
						sort_key: keyAfter(replica.notes(place).filter((n) => !n.parentId))
					};
					void engine.mutate(ws, 'note', id, first, starts);
				}
				void engine.mutate(ws, 'note', id, { created_by: me(), deleted_at: null }, once);
				if (template) addFields(ws, id, template.fields, once);
				if (!begin || replica.noteUpdates(id).some((r) => r.values.data === begin)) return;
				const text = { note_id: id, data: begin, deleted_at: null };
				void engine.mutate(ws, 'note_update', uuid(), text, once);
			},
			once
		);
	}

	/** Has it made by nobody any more, and stay if it is there. */
	leaveBe() {
		this.#rest();
	}

	/** Whether there is anything in it that someone made. */
	get isTouched(): boolean {
		saveTyping();
		return !!this.made && !isUntouched(this.ws, this.made);
	}

	/** Lets it go, if it is there with nothing in it. Its editor is to have saved what it has. */
	leave() {
		this.#rest();
		const note = this.made;
		if (!note || note.createdBy !== me() || !isUntouched(this.ws, note)) return;
		freshNote.done(this.id);
		void letGoOfBlank(this.ws, this.id);
	}
}
