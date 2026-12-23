// Reads what keep.ts put away: the words typed into a live document, as
// Markdown, without the rest of the document; and joins text recovered from
// one place in several goes. Loaded only when something was refused, or when
// the list opens.
import { MarkdownManager } from '@tiptap/markdown';
import type { JSONContent } from '@tiptap/core';
import { yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import { docExtensions } from '../docs/extensions';
import { wordsAdded } from '../manuscript/lost';
import { putIn } from '../sync/docRows';
import { fromBase64 } from '../sync/docs';
import { FRAGMENT } from '../sync/liveBody';
import { NO_REASON } from './keep';
import { recoveredDB, type Recovered } from './store';

function documentOf(updates: string[]): Y.Doc {
	const doc = new Y.Doc();
	// One that does not read leaves the rest as they are; see typedText.
	putIn(
		doc,
		updates.map((data, i) => ({ id: `${i}`, data })),
		null
	);
	return doc;
}

const plain = (node: JSONContent): string =>
	node.text ??
	(node.content ?? []).map(plain).join(node.content?.[0]?.text === undefined ? '\n' : '');

/** Each block of a document, as Markdown. */
function blocksOf(doc: Y.Doc, manager: MarkdownManager): string[] {
	const json = yXmlFragmentToProsemirrorJSON(doc.getXmlFragment(FRAGMENT)) as JSONContent;
	return (json.content ?? []).map((block) => {
		let text = '';
		try {
			text = manager.serialize({ type: 'doc', content: [block] });
		} catch {
			// Words as they are, below.
		}
		return (text.trim() ? text : plain(block)).replace(/\n+$/, '');
	});
}

/**
 * What typing added to a document: every block that is new or changed, as
 * Markdown. Words that have no place in it (their paragraph is gone, or they
 * build on typing this device no longer has) come last, as they were typed.
 */
export function typedText(rows: string[], typed: string[]): string {
	const readable: Uint8Array[] = [];
	const unread: string[] = [];
	for (const u of typed) {
		try {
			const bytes = fromBase64(u);
			Y.decodeUpdate(bytes);
			readable.push(bytes);
		} catch {
			unread.push(u);
		}
	}
	const manager = new MarkdownManager({ extensions: docExtensions() });
	const before = documentOf(rows);
	const after = documentOf([...rows, ...typed]);
	const old = blocksOf(before, manager);
	const out: string[] = [];
	for (const block of blocksOf(after, manager)) {
		const at = old.indexOf(block);
		if (at >= 0) old.splice(at, 1);
		else if (block.trim()) out.push(block);
	}
	if (readable.length) {
		const all = Y.mergeUpdates(readable);
		for (const w of wordsAdded(after, all)) out.push(w.text);
		if (!out.length) for (const w of wordsAdded(before, all)) out.push(w.text);
	}
	before.destroy();
	after.destroy();
	return [...out, ...unread].join('\n\n');
}

/** Whether one text has every line of another. */
const covers = (whole: string, part: string) =>
	part.split('\n').every((line) => !line.trim() || whole.includes(line));

/** Two recovered texts of one place as one, or null when that would lose any of either. */
export function join(old: Recovered, next: Recovered): Recovered | null {
	const parts = old.parts.map((p) => ({ ...p }));
	for (const p of next.parts) {
		const same = parts.find((x) => x.label === p.label);
		if (!same) parts.push(p);
		else if (covers(p.text, same.text)) same.text = p.text;
		else if (!covers(same.text, p.text)) return null;
	}
	return {
		...old,
		name: next.name || old.name,
		where: next.where || old.where,
		at: next.at > old.at ? next.at : old.at,
		why: next.why || old.why,
		parts,
		ops: [...old.ops, ...next.ops],
		updates: [...old.updates, ...next.updates]
	};
}

/** Reads a person's fresh recovered text, oldest first. Returns how many had any. */
export async function readFresh(user: string): Promise<number> {
	return recoveredDB.transaction('rw', recoveredDB.texts, async () => {
		const all = await recoveredDB.texts.where('user').equals(user).sortBy('n');
		let kept = 0;
		for (const r of all.filter((x) => x.fresh)) {
			const before = all.filter((x) => x.ws === r.ws && x.key === r.key && x.n! < r.n! && !x.fresh);
			let next: Recovered = { ...r, parts: r.parts.map((p) => ({ ...p })) };
			delete next.fresh;
			delete next.rows;
			if (r.updates.length) {
				// It may build on typing refused before it.
				const text = typedText(r.rows ?? [], [...before.flatMap((x) => x.updates), ...r.updates]);
				if (text) {
					const same = next.parts.find((p) => p.label === 'Text');
					if (!same) next.parts.push({ label: 'Text', text });
					else if (!covers(same.text, text)) same.text = `${same.text}\n\n${text}`;
				}
			}
			// Typing that only took words out has none to keep.
			if (!next.parts.length) {
				await recoveredDB.texts.delete(r.n!);
				all.splice(all.indexOf(r), 1);
				continue;
			}
			kept++;
			const last = before.at(-1);
			const joined = last && join(last, next);
			if (joined) {
				await recoveredDB.texts.delete(r.n!);
				all.splice(all.indexOf(r), 1);
				next = joined;
			}
			next.why ||= NO_REASON;
			await recoveredDB.texts.put(next);
			all.splice(
				all.findIndex((x) => x.n === next.n),
				1,
				next
			);
		}
		return kept;
	});
}
