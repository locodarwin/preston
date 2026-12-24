// Comments being written: they are in no note until they are posted, so this device
// keeps them as they are typed, for the box to show again. They outlast a reload, a
// closed tab and a session that ended, for whoever wrote them alone (signout.ts).
//
// Each has a key of its own, as each edit has (journal.ts): of one list, a window would
// write back what it read before another one's words were in it.
import { sayNoRoom } from './noRoom';

/** What each one's key begins with. */
const EACH = 'preston.drafts/';
/** Where versions before kept them all, in one list. */
const LIST = 'preston.drafts';
/** How soon one there was no room for is tried again, in milliseconds. */
const AGAIN = 5000;

/** Where a comment is being written. */
export interface DraftPlace {
	/** `words` picked in the note, the `note` as a whole, `reply:<thread>` or `edit:<comment>`. */
	on: string;
	/** The words picked, and where they are. */
	anchor?: string;
	quote?: string;
}

export interface CommentDraft extends DraftPlace {
	user: string;
	ws: string;
	note: string;
	text: string;
	at: number;
}

type Where = Pick<CommentDraft, 'user' | 'ws' | 'note'> & DraftPlace;

/** Those there was no room for, as they are in this page. */
let page: CommentDraft[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;

const same = (a: Where, b: Where) =>
	a.user === b.user &&
	a.ws === b.ws &&
	a.note === b.note &&
	a.on === b.on &&
	(a.anchor ?? '') === (b.anchor ?? '');

const keyOf = (d: Where) => EACH + JSON.stringify([d.user, d.ws, d.note, d.on, d.anchor ?? '']);

function parsed(text: string | null): unknown {
	try {
		return JSON.parse(text ?? 'null');
	} catch {
		return null;
	}
}
const isDraft = (v: unknown): v is CommentDraft =>
	typeof (v as CommentDraft | null)?.text === 'string';

/** Those in the list of a version before. */
function listed(): CommentDraft[] {
	const v = parsed(localStorage.getItem(LIST));
	return Array.isArray(v) ? v.filter(isDraft) : [];
}
/** Takes some out of that list. */
function unlist(which: (d: CommentDraft) => boolean) {
	const list = listed();
	const rest = list.filter((d) => !which(d));
	if (rest.length === list.length) return;
	if (rest.length) localStorage.setItem(LIST, JSON.stringify(rest));
	else localStorage.removeItem(LIST);
}

function stored(): CommentDraft[] {
	try {
		const own: CommentDraft[] = [];
		for (let i = 0; i < localStorage.length; i++) {
			const name = localStorage.key(i);
			const v = name?.startsWith(EACH) ? parsed(localStorage.getItem(name)) : null;
			if (isDraft(v) && name === keyOf(v)) own.push(v);
		}
		return [...listed().filter((d) => !own.some((o) => same(o, d))), ...own];
	} catch {
		return [];
	}
}

/** All there are, as this page has them. */
const all = () => [...stored().filter((d) => !page.some((p) => same(p, d))), ...page];

/** False if the browser would not hold it. */
function write(d: CommentDraft): boolean {
	try {
		localStorage.setItem(keyOf(d), JSON.stringify(d));
		unlist((one) => same(one, d));
		return true;
	} catch {
		return false;
	}
}

/** Keeps what only this page has. What there is no room for is tried again, and the person told. */
function keep() {
	clearTimeout(timer);
	page = page.filter((d) => !write(d));
	if (page.length) timer = setTimeout(keep, AGAIN);
	sayNoRoom('comment', page.length ? 'comment' : null);
}

export function keepDraft(where: Where, text: string): void {
	if (!text.trim()) return dropDrafts((d) => same(d, where));
	page = [...page.filter((d) => !same(d, where)), { ...where, text, at: Date.now() }];
	keep();
}

export const draftAt = (where: Where): string => all().find((d) => same(d, where))?.text ?? '';

/** A person's, oldest first; of one note, if it is given. */
export const draftsOf = (user: string, note?: string): CommentDraft[] =>
	all()
		.filter((d) => d.user === user && (note === undefined || d.note === note))
		.sort((a, b) => a.at - b.at);

/** Those of a person that there was no room for: they are in this page only. */
export const roomlessDrafts = (user: string): CommentDraft[] => page.filter((d) => d.user === user);

/** Those of anyone but this person. */
export const draftsOfOthers = (me: string): CommentDraft[] => all().filter((d) => d.user !== me);

export function dropDrafts(which: (d: CommentDraft) => boolean): void {
	const gone = all().filter(which);
	if (!gone.length) return;
	page = page.filter((d) => !which(d));
	try {
		for (const d of gone) localStorage.removeItem(keyOf(d));
		unlist((one) => gone.some((d) => same(d, one)));
	} catch {
		// storage blocked: nothing was kept
	}
	keep();
}

/** What a comment as it stands is known by, for what the person agrees to lose. */
export const draftId = (d: CommentDraft): string =>
	['comment', d.ws, d.note, d.on, d.anchor ?? '', d.text].join(' ');
