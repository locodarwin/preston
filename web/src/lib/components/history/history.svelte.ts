// What the History panel and the page beside it share: the scene whose
// history shows, its earlier versions, the drafts of the book, and what is
// open to read or compare in place of the text. The editor stays where it is
// behind it, and everything put back into a scene goes through it, so its own
// undo has it.
/* eslint-disable svelte/prefer-svelte-reactivity -- plain maps on purpose: made anew when they change */
import { SvelteMap } from 'svelte/reactivity';
import { online } from 'svelte/reactivity/window';
import type { Node as PNode } from '@tiptap/pm/model';
import { tick, untrack } from 'svelte';
import { KIND_NAMES, sectionName } from '../../book/names';
import { numbersOf } from '../../book/numbers';
import { announce } from '../../announce.svelte';
import { api, ApiError, call, messageOf, type Schemas } from '../../api/client';
import {
	bookNow,
	compareBooks,
	draftById,
	draftSections,
	draftsOf,
	loadDraft,
	mayMakeDrafts,
	restoreBook,
	restoreScene,
	wordsChanged,
	type BookChanges,
	type BookText,
	type Draft,
	type DraftSection
} from '../../drafts';
import type { Manuscript } from '../../manuscript/manuscript';
import { count } from '../../manuscript/words';
import { engine } from '../../sync/engine.svelte';
import { HISTORY_WAIT, sendTyping } from '../../sync/sendTyping';
import { toasts } from '../../toasts.svelte';
import { childrenOf, compare, restoring, type Row } from './compare';
import { blocksToPut, wordsBetween } from './read';
import { moment } from './when';

export type Version = Schemas['PageVersion'];

/** A draft by its ID, or null for the book as it is now. */
export type Side = string | null;

/** What shows in place of the text. */
export type View =
	/** An earlier version of the open scene beside the scene now. */
	| { kind: 'version'; version: Version }
	/** The open scene as a draft has it, beside the scene now. */
	| { kind: 'scene'; draft: string }
	/** A whole draft, to read. */
	| { kind: 'read'; draft: string }
	/** Every section that differs between a draft and another, or now; or the words of one. */
	| { kind: 'changes'; before: string; after: Side; section?: string };

/** How long after someone else's typing the page is compared again, in milliseconds. */
const FOLLOW = 200;
/** How long after a save the versions are asked for again. */
const RELOAD = 2000;
/** How long a comparison goes on before the page gets a turn. */
const SLICE = 12;
/** How many drafts are held in memory at once. */
const HELD = 4;

export interface Failure {
	offline: boolean;
	message: string;
}
export const failureOf = (err: unknown, offline: string): Failure =>
	err instanceof ApiError && err.code === 'network'
		? { offline: true, message: offline }
		: { offline: false, message: messageOf(err) };

export interface Words {
	added: number;
	removed: number;
}

/** What changed between two books, with the words of each section as they are counted. */
export interface BookComparison {
	before: BookText;
	after: BookText;
	changes: BookChanges;
	/** By the section's ID in the later book, or in the earlier one when it is gone from there. */
	words: ReadonlyMap<string, Words>;
	/** The whole book's, once every section has been counted. */
	total: Words | null;
}

/** Chooses among the rows of a comparison with a text as it is at that moment. */
type Pick = (rows: Row[], now: PNode[]) => Row[];

/** Something done from the history that can be undone: a step of the book's own list, or anything else. */
type Done = { toast: number } & (
	{ book: Manuscript; step: object } | { undo: () => Promise<unknown> }
);

/** A restore that was let go, and why, in words for the person. */
class Stopped extends Error {}

export class BookHistory {
	/** The section open in the book. */
	sectionId = $state<string | null>(null);
	tab = $state<'scene' | 'drafts'>('scene');
	view = $state.raw<View | null>(null);
	/** The draft picked in the list of drafts. */
	draft = $state<string | null>(null);

	versions = $state.raw<Version[] | null>(null);
	failed = $state.raw<Failure | null>(null);
	#for: string | null = null;
	#asked = 0;

	book = $state.raw<Manuscript | null>(null);
	/** The open scene's text as it is now. */
	now = $state.raw<PNode | null>(null);
	/** Whether something is being put back, or a draft made. */
	busy = $state(false);
	/** The version or draft whose comparison with the open scene is on the screen, to be restored. */
	compared = $state.raw<View | null>(null);

	/** What the undo keys take back, the last at the end, and what they do again. */
	#done: Done[] = [];
	#undone: Done[] = [];
	/** The book's steps are changed from here just now. */
	#mine = false;

	/** The sections of each draft whose list has been read; null for one that cannot be read just now. */
	readonly inDrafts = new SvelteMap<string, DraftSection[] | null>();
	/** Words added and cut since the draft before, by the later draft's ID. */
	readonly since = new SvelteMap<string, Words | null>();
	#texts = new Map<string, Promise<BookText>>();
	#stop: () => void;
	#off: (() => void) | undefined;
	#closed = false;

	constructor(
		readonly ws: string,
		readonly projectId: string
	) {
		this.#stop = $effect.root(() => {
			$effect(() => {
				const id = this.sectionId;
				const book = this.book;
				untrack(() => this.#follow(book, id));
			});
			// Anything else done in the text comes after what was done here.
			$effect(() => {
				this.#forget();
				return this.book?.on('history', () => this.#mine || this.#forget());
			});
			$effect(() => {
				if (this.sectionId) untrack(() => this.#load());
			});
			// A save made a version, or added to one: the list is asked for again.
			$effect(() => {
				void engine.replica(ws)?.section(this.sectionId ?? '')?.body;
				if (engine.state !== 'synced' || engine.pending) return;
				const timer = setTimeout(() => void this.#load(), this.failed?.offline ? 0 : RELOAD);
				return () => clearTimeout(timer);
			});
			// Which of the drafts have this scene, and how long it was in them.
			$effect(() => {
				const drafts = this.drafts;
				const reach = !this.offline;
				untrack(() => void this.#readLists(drafts, reach));
			});
		});
	}

	close() {
		this.#closed = true;
		this.#stop();
		this.#off?.();
	}

	get section() {
		return engine.replica(this.ws)?.section(this.sectionId ?? '');
	}
	/** What the open section is called, with its number. */
	get sectionName(): string {
		const { section } = this;
		const replica = engine.replica(this.ws);
		if (!section || !replica) return '';
		const number = numbersOf(replica.sections(this.projectId)).get(section.id);
		return sectionName(section, number, replica.anyProject(this.projectId)?.language);
	}
	/** What the open section is: "scene", "chapter". */
	get kindName(): string {
		return KIND_NAMES[this.section?.kind ?? 'scene'].toLowerCase();
	}
	get drafts(): Draft[] {
		return draftsOf(this.ws, this.projectId);
	}
	get mayMake(): boolean {
		return mayMakeDrafts(this.ws, this.projectId);
	}
	/** Whether the text can be changed: an archived book's cannot. */
	get mayWrite(): boolean {
		const project = engine.replica(this.ws)?.anyProject(this.projectId);
		return !!project && !project.archivedAt && !project.deletedAt;
	}
	/** The sync engine learns that it is offline when it next sends something; the browser may know before. */
	get offline(): boolean {
		return engine.state === 'offline' || online.current === false;
	}
	/** Why the book cannot be restored from a draft just now, or nothing when it can. */
	whyNot(draft: Draft): string {
		if (this.offline) return 'Restoring the book needs a connection.';
		return draft.state === 'saved' ? '' : "This draft hasn't been sent yet.";
	}

	/**
	 * Goes on with another section of the book: its text as it is now, or, with a
	 * draft open, the same section there.
	 */
	setSection(id: string | null) {
		if (id === this.sectionId) return;
		const first = this.sectionId === null;
		this.sectionId = id;
		const { view } = this;
		if (view?.kind === 'version' || view?.kind === 'scene') this.view = null;
		else if (view?.kind === 'changes' && id && !first) this.view = { ...view, section: id };
	}

	// The text as it is now

	#follow(book: Manuscript | null, id: string | null) {
		this.#off?.();
		this.#off = undefined;
		this.now = null;
		if (!book || !id) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const look = () => {
			timer = undefined;
			if (book.closed) return;
			const now = book.textNode(id);
			// Off the page it is read anew each time.
			if (now && (!this.now || (now !== this.now && !now.eq(this.now)))) this.now = now;
		};
		const off = book.on('change', () => (timer ??= setTimeout(look, FOLLOW)));
		this.#off = () => {
			off();
			clearTimeout(timer);
		};
		look();
		if (!this.now)
			void book.bring(id).then(() => {
				if (this.book === book && this.sectionId === id) look();
			});
	}

	nowBlocks(): PNode[] {
		return this.now ? childrenOf(this.now) : [];
	}
	/** The words of the open scene now. */
	nowWords(): number {
		return this.now ? count(this.now).words : 0;
	}

	// Versions

	async #load() {
		const id = this.sectionId;
		if (!id || this.#closed) return;
		const opened = id !== this.#for;
		if (opened) {
			this.#for = id;
			this.versions = null;
			this.failed = null;
		}
		const asked = ++this.#asked;
		try {
			// What was typed a moment ago is part of it. Asked for again, it is
			// because that has just been sent.
			if (opened) await untrack(() => sendTyping(HISTORY_WAIT));
			if (asked !== this.#asked) return;
			const versions = await call(
				api.GET('/libraries/{libraryId}/sections/{sectionId}/versions', {
					params: { path: { libraryId: this.ws, sectionId: id } }
				})
			);
			if (asked !== this.#asked) return;
			this.versions = versions;
			this.failed = null;
		} catch (err) {
			if (asked !== this.#asked) return;
			// Written here and not on the server yet: it has no history there.
			if (err instanceof ApiError && err.status === 404) this.versions = [];
			else if (!this.versions)
				this.failed = failureOf(err, "Earlier versions can't be loaded while you're offline.");
		}
	}
	retry() {
		this.failed = null;
		void this.#load();
	}

	// Drafts

	/** A draft's whole text, or the book's as it is now. */
	textOf(side: Side): Promise<BookText> {
		if (side === null) return bookNow(this.ws, this.projectId);
		const had = this.#texts.get(side);
		if (had) {
			this.#texts.delete(side);
			this.#texts.set(side, had);
			return had;
		}
		const asked = loadDraft(this.ws, side);
		this.#texts.set(side, asked);
		asked.catch(() => this.#texts.delete(side));
		if (this.#texts.size > HELD) this.#texts.delete(this.#texts.keys().next().value!);
		return asked;
	}

	async #readLists(drafts: Draft[], online: boolean) {
		for (const d of drafts) {
			if (this.#closed) return;
			if (this.inDrafts.get(d.id) || (this.inDrafts.has(d.id) && !online)) continue;
			this.inDrafts.set(d.id, await draftSections(this.ws, d.id).catch(() => null));
		}
	}
	/** The open scene in a draft: null when it is not in it, undefined while that is not known. */
	sceneIn(draftId: string): DraftSection | null | undefined {
		const list = this.inDrafts.get(draftId);
		return list ? (list.find((s) => s.id === this.sectionId) ?? null) : undefined;
	}

	/** Works out the words added and cut since the draft before each, one after another. */
	async countSince(drafts: Draft[]) {
		for (let i = 0; i < drafts.length - 1; i++) {
			const [d, before] = [drafts[i], drafts[i + 1]];
			if (this.#closed || this.tab !== 'drafts') return;
			if (this.since.get(d.id)) continue;
			try {
				const words = wordsChanged(await this.textOf(before.id), await this.textOf(d.id));
				this.since.set(d.id, await words);
			} catch {
				this.since.set(d.id, null);
			}
			await new Promise((r) => setTimeout(r));
		}
	}

	/** Compares two books, handing over what it has as it goes. It stops when told that nobody waits. */
	async compareBooks(
		sides: { before: string; after: Side },
		show: (c: BookComparison) => void,
		waiting: () => boolean
	) {
		const before = await this.textOf(sides.before);
		const after = await this.textOf(sides.after);
		if (!waiting()) return;
		const changes = await compareBooks(before, after);
		if (!waiting()) return;
		const words = new Map<string, Words>();
		const total = { added: 0, removed: 0 };
		const say = (done: boolean) =>
			show({ before, after, changes, words: new Map(words), total: done ? { ...total } : null });
		say(false);
		let until = performance.now() + SLICE;
		let said = performance.now();
		for (const c of changes.sections) {
			const counted = wordsOfChange(c, before, after);
			if (!counted) continue;
			words.set((c.after ?? c.before)!.id, counted);
			total.added += counted.added;
			total.removed += counted.removed;
			if (performance.now() < until) continue;
			if (performance.now() - said > 250) {
				said = performance.now();
				say(false);
			}
			await new Promise((r) => setTimeout(r));
			if (!waiting()) return;
			until = performance.now() + SLICE;
		}
		say(true);
	}

	// Undo, for what is done from here

	/** Has the undo keys know nothing of what was done before: something else came after it. */
	#forget() {
		this.#done = [];
		this.#undone = [];
	}
	/** Changes the book's list of steps without that counting as something else. */
	#ours<T>(change: () => T): T {
		this.#mine = true;
		try {
			return change();
		} finally {
			this.#mine = false;
		}
	}

	/** Says what was done, and offers to undo it: from the message, and with the keys while it is the last. */
	did(said: string, undo: () => Promise<unknown>) {
		const done: Done = { undo, toast: 0 };
		done.toast = toasts.show(said, { onundo: () => void this.#takeBack(done) });
		this.#done.push(done);
		this.#undone = [];
	}
	/** The same for what was put back into the text, for as long as nothing is done there since. */
	#didInText(book: Manuscript, said: string) {
		const step = book.lastStep;
		if (!step) return;
		const done: Done = { book, step, toast: 0 };
		done.toast = toasts.show(said, {
			onundo: () => {
				if (!this.#takeBack(done))
					toasts.show("That can't be undone anymore. The scene's history has it as it was before.");
			}
		});
		this.#done.push(done);
		this.#undone = [];
		const off = book.on('history', () => {
			off();
			toasts.dismiss(done.toast);
		});
	}
	#takeBack(done: Done): boolean {
		this.#done = this.#done.filter((d) => d !== done);
		toasts.dismiss(done.toast);
		if ('undo' in done) {
			void done.undo();
			return true;
		}
		if (!this.#ours(() => done.book.take(done.step, 'undo'))) return false;
		this.#undone.push(done);
		return true;
	}

	/**
	 * What the undo keys do here: they take back the last thing done from the
	 * history. The text may be out of sight, so nothing typed in it is ever touched.
	 */
	undo() {
		const last = this.#done.at(-1);
		if (last && this.#takeBack(last)) announce('Undone.');
	}
	redo() {
		const last = this.#undone.pop();
		if (!last || !('step' in last)) return;
		if (!this.#ours(() => last.book.take(last.step, 'redo'))) return;
		this.#done.push(last);
		announce('Redone.');
	}

	// Putting back

	/**
	 * Does what puts something back, one at a time, and says why when it could
	 * not. Another scene or project may be opened while it waits for something:
	 * `here` is called after each wait, and stops it then.
	 */
	async #restoring<T>(
		name: string,
		offline: string,
		restore: (here: () => void) => Promise<T>
	): Promise<T | false> {
		if (this.busy) return false;
		this.busy = true;
		const { sectionId, book } = this;
		const here = () => {
			if (this.#closed || this.book !== book || book?.closed)
				throw new Stopped(`${name} wasn't restored: its history was closed first.`);
			if (this.sectionId !== sectionId)
				throw new Stopped(`${name} wasn't restored: another section was opened first.`);
		};
		try {
			return await restore(here);
		} catch (err) {
			if (err instanceof Stopped) toasts.show(err.message);
			else toasts.error(failureOf(err, offline).message);
			return false;
		} finally {
			this.busy = false;
		}
	}

	/** Puts rows of a comparison of a section back as they were. */
	restoreRows(sectionId: string, then: PNode[], pick: Pick, said: string): Promise<boolean> {
		const { book } = this;
		if (!book || book.closed) return Promise.resolve(false);
		return this.#restoring('The paragraph', OFFLINE_DRAFT, (here) =>
			this.#put(book, sectionId, then, pick, said, here)
		);
	}
	async #put(
		book: Manuscript,
		sectionId: string,
		then: PNode[],
		pick: Pick,
		said: string,
		here: () => void
	): Promise<boolean> {
		await book.bring(sectionId);
		here();
		// As it is this moment: someone may have written in it since it was drawn.
		const now = book.textNode(sectionId);
		const blocks = now ? childrenOf(now) : [];
		const all = compare(then, blocks).rows;
		if (now && all.every((r) => r.kind === 'same')) {
			toasts.show('It reads like that already.');
			return false;
		}
		const rows = pick(all, blocks).filter((r) => r.kind !== 'same');
		if (now && !rows.length) {
			toasts.show('Someone changed this text meanwhile. Look at it again before you restore it.');
			return false;
		}
		const put = () => book.replaceBlocks(sectionId, restoring(rows, then));
		if (!now || this.#ours(put) === null) {
			toasts.error("This text can't be changed just now. Try again in a moment.");
			return false;
		}
		this.#didInText(book, said);
		if (this.sectionId === sectionId) this.now = book.textNode(sectionId);
		return true;
	}

	/** Puts the open scene back as what is chosen in its history has it, and shows the scene with it. */
	async restoreChosen() {
		// All of it as it is now: another scene may be open by the time the text is here.
		const { view, sectionId: id, sectionName: name, book } = this;
		if (!id || !book || !view || view !== this.compared) return;
		if (view.kind !== 'version' && view.kind !== 'scene') return;
		const said =
			view.kind === 'version'
				? `Restored the version from ${moment(view.version.at)}`
				: `Restored ${name} from ${this.nameOf(view.draft)}`;
		await this.#restoring(name, OFFLINE_DRAFT, async (here) => {
			const markdown =
				view.kind === 'version' ? view.version.body : (await this.textOf(view.draft)).textOf(id);
			here();
			const then = blocksToPut(markdown, book.state.schema);
			if (!(await this.#put(book, id, then, (rows) => rows, said, here))) return;
			if (this.view === view) this.view = null;
			announce(said);
			await tick();
			if (this.sectionId === id && !book.closed) book.goTo(id, { focus: false });
		});
	}

	/** Puts one section back as a draft has it: in the book, out of the trash, or made again. */
	restoreFromDraft(draft: Draft, section: DraftSection, name: string): Promise<boolean> {
		const { book } = this;
		const said = `Restored ${name} from ${draft.name}`;
		return this.#restoring(name, OFFLINE_DRAFT, async (here) => {
			const text = (await this.textOf(draft.id)).textOf(section.id);
			here();
			const now = engine.replica(this.ws)?.section(section.id);
			if (book && now && !now.deletedAt) {
				const then = blocksToPut(text, book.state.schema);
				return this.#put(book, section.id, then, (rows) => rows, said, here);
			}
			const { how, undo } = await restoreScene(this.ws, draft.id, section.id);
			if (how === 'same') toasts.show(`${name} is as it was in ${draft.name} already`);
			else this.did(said, undo);
			return true;
		});
	}

	/** Makes the whole book as it was in a draft. The server keeps the book as it is now as a draft first. */
	async restoreBook(draft: Draft): Promise<boolean> {
		if (this.busy) return false;
		this.busy = true;
		const { id, name } = draft;
		const put = async (id: string, words: string, undoable: boolean) => {
			const { view } = this;
			const { before } = await restoreBook(this.ws, id);
			toasts.show(words, {
				sticky: undoable,
				closable: undoable,
				...(undoable
					? {
							action: {
								label: 'Undo restore',
								run: () =>
									void put(before, 'The restore was undone', false).catch((err) =>
										toasts.error(failureOf(err, OFFLINE_RESTORE).message)
									)
							}
						}
					: {})
			});
			// It came after whatever was put back before it.
			this.#forget();
			if (this.view === view) this.view = null;
		};
		try {
			await put(id, `The book is as it was in ${name}`, true);
			return true;
		} catch (err) {
			toasts.error(failureOf(err, OFFLINE_RESTORE).message);
			return false;
		} finally {
			this.busy = false;
		}
	}

	nameOf(side: Side): string {
		return side === null ? 'now' : (draftById(this.ws, side)?.name ?? 'a deleted draft');
	}
	momentOf(side: string): string {
		const at = draftById(this.ws, side)?.madeAt;
		return at ? moment(at) : '';
	}
}

export const OFFLINE_DRAFT =
	"This draft isn't on this device yet, and can't be loaded while you're offline.";
const OFFLINE_RESTORE = "The book can't be restored while you're offline.";

/** The words that went and came in one section, or null when none could have. */
export function wordsOfChange(
	c: BookChanges['sections'][number],
	before: BookText,
	after: BookText
): Words | null {
	if (!c.before) return { added: c.after!.words, removed: 0 };
	if (!c.after) return { added: 0, removed: c.before.words };
	return c.textChanged ? wordsBetween(before.textOf(c.before.id), after.textOf(c.after.id)) : null;
}
