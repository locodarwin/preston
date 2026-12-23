// Comments being written: they are in no note until they are posted, so this device
// keeps them as they are typed, for the box to show again. They outlast a reload, a
// closed tab and a session that ended, for whoever wrote them alone (signout.ts).
const KEY = 'preston.drafts';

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

function read(): CommentDraft[] {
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
	const rest = read().filter((d) => !same(d, where));
	if (text.trim()) rest.push({ ...where, text, at: Date.now() });
	write(rest);
}

export const draftAt = (where: Where): string => read().find((d) => same(d, where))?.text ?? '';

/** A person's, oldest first; of one note, if it is given. */
export const draftsOf = (user: string, note?: string): CommentDraft[] =>
	read()
		.filter((d) => d.user === user && (note === undefined || d.note === note))
		.sort((a, b) => a.at - b.at);

/** Those of anyone but this person. */
export const draftsOfOthers = (me: string): CommentDraft[] => read().filter((d) => d.user !== me);

export function dropDrafts(which: (d: CommentDraft) => boolean): void {
	const all = read();
	const rest = all.filter((d) => !which(d));
	if (rest.length !== all.length) write(rest);
}

/** What a comment as it stands is known by, for what the person agrees to lose. */
export const draftId = (d: CommentDraft): string =>
	['comment', d.ws, d.note, d.on, d.anchor ?? '', d.text].join(' ');
