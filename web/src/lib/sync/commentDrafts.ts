// Comments being written: they are in no note until they are posted, so this device
// keeps them as they are typed, for the box to show again. They outlast a reload, a
// closed tab and a session that ended, for whoever wrote them alone (signout.ts).
import { sayNoRoom } from './noRoom';

const KEY = 'preston.drafts';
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

/** All there are, as this page has them. */
const all = () => [...stored().filter((d) => !page.some((p) => same(p, d))), ...page];

/** Keeps these, or remembers the one there was no room for, and says so. */
function keep(list: CommentDraft[], last?: CommentDraft) {
	clearTimeout(timer);
	if (write(list)) page = [];
	else if (last) page = [...page.filter((d) => !same(d, last)), last];
	if (page.length) timer = setTimeout(() => keep(all()), AGAIN);
	sayNoRoom('comment', page.length ? 'comment' : null);
}

function stored(): CommentDraft[] {
	try {
		const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
		return Array.isArray(v) ? v.filter((d) => d && typeof d.text === 'string') : [];
	} catch {
		return [];
	}
}

/** False if the browser would not hold them. */
function write(list: CommentDraft[]): boolean {
	try {
		if (list.length) localStorage.setItem(KEY, JSON.stringify(list));
		else localStorage.removeItem(KEY);
		return true;
	} catch {
		return false;
	}
}

const same = (a: Where, b: Where) =>
	a.user === b.user &&
	a.ws === b.ws &&
	a.note === b.note &&
	a.on === b.on &&
	(a.anchor ?? '') === (b.anchor ?? '');

export function keepDraft(where: Where, text: string): void {
	const rest = all().filter((d) => !same(d, where));
	page = page.filter((d) => !same(d, where));
	const draft = text.trim() ? { ...where, text, at: Date.now() } : undefined;
	keep(draft ? [...rest, draft] : rest, draft);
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
	const before = all();
	const rest = before.filter((d) => !which(d));
	if (rest.length === before.length) return;
	page = page.filter((d) => !which(d));
	keep(rest);
}

/** What a comment as it stands is known by, for what the person agrees to lose. */
export const draftId = (d: CommentDraft): string =>
	['comment', d.ws, d.note, d.on, d.anchor ?? '', d.text].join(' ');
