// What the app does with tags: put on notes, taken off them, and changed on every note
// that has them. Each is ordinary edits of notes, together in one step, so it works offline
// and one undo reverses it. No note's title or text is touched.
import { isLocked } from '../noteLock';
import { mayEdit } from '../subnotebookRole';
import {
	hasTag,
	isInside,
	isTag,
	MAX_TAG,
	MAX_TAGS,
	sameTag,
	tagKey,
	tagsChangedTo
} from '../tags';
import { replicaOf } from './data';
import { engine } from './engine.svelte';
import type { Note } from './entities';

/** What a change of some notes' tags did, and what reverses exactly that. */
export interface Retagged {
	/** How many notes it changed. */
	changed: number;
	/** How many it left, for they are locked or this person may only read them. */
	kept: number;
	/** How many it left for having as many tags as a note can. */
	full: number;
	done: Promise<unknown>;
	undo: () => Promise<boolean>;
}

/** Whether this person can change a note's tags as it is. */
export const mayTag = (ws: string, note: Note): boolean =>
	!isLocked(note) && mayEdit(ws, note.subnotebookId);

/** A tag as the notes here have it already, or as much of it as they do. */
export function asWritten(ws: string, tag: string): string {
	const there = replicaOf(ws).tags();
	const parts = tag.split('/');
	for (let n = parts.length; n; n--) {
		const known = there.get(tagKey(parts.slice(0, n).join('/')));
		if (known) return [known.tag, ...parts.slice(n)].join('/');
	}
	return tag;
}

function retag(ws: string, changes: Map<string, string[]>) {
	const step = engine.track(() =>
		engine.together(ws, () => {
			for (const [id, tags] of changes) void engine.mutate(ws, 'note', id, { tags });
		})
	);
	return { changed: changes.size, ...step };
}

/** Puts a tag on notes, or with on false takes just that one off them. */
export function setTag(ws: string, noteIds: Iterable<string>, tag: string, on: boolean): Retagged {
	const replica = replicaOf(ws);
	const written = asWritten(ws, tag);
	const changes = new Map<string, string[]>();
	let [kept, full] = [0, 0];
	for (const id of noteIds) {
		const note = replica.note(id);
		if (!note || hasTag(note.tags, tag) === on) continue;
		if (!mayTag(ws, note)) kept++;
		else if (!on)
			changes.set(
				id,
				note.tags.filter((t) => !sameTag(t, tag))
			);
		else if (note.tags.length >= MAX_TAGS) full++;
		else changes.set(id, [...note.tags, written]);
	}
	return { ...retag(ws, changes), kept, full };
}

/** What changing a tag on every note would do. */
export interface TagPlan {
	from: string;
	/** What it is called after, or empty when it is taken off. */
	to: string;
	/** What the tags of each note that changes become. */
	changes: Map<string, string[]>;
	/** How many more notes have it that this person can't change. */
	kept: number;
	/** Whether there is such a tag already, so that the two become one. */
	merges: boolean;
	/** Why it can't be done, or empty. */
	wrong: string;
}

/**
 * Plans calling a tag, with those inside it, something else on every note this person
 * can change, or for '' taking them off. Nothing is done until doPlan.
 */
export function planTagChange(ws: string, from: string, to: string): TagPlan {
	const replica = replicaOf(ws);
	const itself = to !== '' && sameTag(from, to);
	const plan: TagPlan = {
		from,
		// Another tag that is there is taken as it is written; its own capitals may change.
		to: to && !itself ? asWritten(ws, to) : to,
		changes: new Map(),
		kept: 0,
		merges: to !== '' && !itself && replica.tags().has(tagKey(to)),
		wrong: ''
	};
	if (to && !isTag(to))
		plan.wrong = 'A tag has letters, digits, - and _, with / for one inside another.';
	else if (to && !itself && isInside(to, from)) plan.wrong = 'A tag cannot go inside itself.';
	if (plan.wrong) return plan;
	for (const note of replica.taggedNotes()) {
		if (!note.tags.some((t) => isInside(t, from))) continue;
		const tags = tagsChangedTo(note.tags, from, plan.to);
		if (tags.length === note.tags.length && tags.every((t, i) => t === note.tags[i])) continue;
		if (!mayTag(ws, note)) plan.kept++;
		else {
			if (!tags.every(isTag))
				plan.wrong = `One of the tags inside it would be longer than ${MAX_TAG} characters.`;
			plan.changes.set(note.id, tags);
		}
	}
	return plan;
}

/** Does what was planned, as one step. */
export const doPlan = (ws: string, plan: TagPlan): Retagged => ({
	...retag(ws, plan.changes),
	kept: plan.kept,
	full: 0
});
