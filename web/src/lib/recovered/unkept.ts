// Puts writing that this device has no room for into words, to be shown as the person is
// signed out (leftOnPage.svelte.ts). Loaded with the app: once the session is over
// the server may be out of reach.
import * as Y from 'yjs';
import { noteName, titled } from '../noteName';
import type { CommentDraft } from '../sync/commentDrafts';
import type { Pending } from '../sync/db';
import { merged, putIn } from '../sync/docRows';
import { wordsAdded } from '../sync/lost';
import { upgrade } from '../sync/outbox';
import { roomlessTyping, Shelf, writingIn, type Names } from './keep';
import type { Recovered } from './store';

const WHY = 'This device had no room to keep it.';

/** The words typing added to a document, with none of their formatting. */
function plainly(rows: string[], typed: string[]): string {
	const asRows = (list: string[]) => list.map((data, i) => ({ id: `${i}`, data }));
	const update = merged(asRows(typed));
	if (!update) return '';
	const before = new Y.Doc();
	putIn(before, asRows(rows), null);
	const words = wordsAdded(before, update).map((w) => w.text);
	before.destroy();
	return words.join('\n\n');
}

/** What was typed in a document, as Recovered text would show it. */
async function typed({ rows = [], updates }: Recovered): Promise<string> {
	try {
		const { typedText } = await import('./read');
		return typedText(rows, updates);
	} catch (err) {
		console.warn('Preston: read without its formatting:', err);
		return plainly(rows, updates);
	}
}

/** What a person wrote in these edits and comments, and in typing that waits for room, in words. */
export async function inWords(
	user: string,
	edits: Pending[],
	comments: CommentDraft[],
	replicas: ReadonlyMap<string, Names>
): Promise<Recovered[]> {
	const found = roomlessTyping(user);
	for (const ws of new Set(edits.map((p) => p.ws))) {
		const those = edits.filter((p) => p.ws === ws);
		const refused = those.map((p) => ({ op: upgrade(p) ?? p.op, why: WHY }));
		found.push(...(await writingIn(Shelf.bare(user), ws, refused, replicas.get(ws))));
	}
	for (const c of comments) {
		const note = replicas.get(c.ws)?.get('note', c.note)?.values;
		const text = (v: unknown) => (typeof v === 'string' ? v : '');
		found.push({
			...{ user, ws: c.ws, key: `comment:${c.on}:${c.at}`, kind: 'comment' },
			...{
				name: noteName(
					titled({ title: text(note?.title), body: '', day: text(note?.day) }, true),
					text(note?.body)
				),
				where: ''
			},
			...{ at: new Date(c.at).toISOString(), why: WHY },
			...{ parts: [{ label: 'Comment', text: c.text }], ops: [], updates: [] }
		});
	}
	const out: Recovered[] = [];
	for (const r of found) {
		const text = r.updates.length ? await typed(r) : '';
		const parts = text ? [...r.parts, { label: 'Text', text }] : r.parts;
		if (parts.length || r.file) out.push({ ...r, why: WHY, parts });
	}
	return out;
}
