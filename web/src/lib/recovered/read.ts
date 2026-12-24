// Reads what keep.ts put away: the words typed into a live document, as
// Markdown, without the rest of the document; and joins text recovered from
// one place in several goes. Loaded only when something was refused, or when
// the list opens.
import type { JSONContent } from '@tiptap/core';
import { yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import { docExtensions } from '../docs/extensions';
import { markdownReader, type MarkdownManager } from '../docs/ownMarkdown';
import { putIn } from '../sync/docRows';
import { fromBase64 } from '../sync/docs';
import { FRAGMENT } from '../sync/liveBody';
import { wordsAdded } from '../sync/lost';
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
		// Its marks alone are not words that anyone typed.
		if (block.type === 'heading' && !block.content?.length) return '';
		let text = '';
		// The drawing is kept by itself, or is on the server: its marker says nothing to a person.
		if (block.type === 'drawingEmbed')
			return block.attrs?.name ? `(Drawing: ${block.attrs.name})` : '(Drawing)';
		try {
			text = manager.serialize({ type: 'doc', content: [block] });
		} catch {
			// Words as they are, below.
		}
		return (text.trim() ? text : plain(block)).replace(/\n+$/, '');
	});
}

const reader = () => markdownReader(docExtensions());

/**
 * What typing added to a document: every block that is new or changed, as
 * Markdown. Words that have no place in it (their paragraph is gone, or they
 * build on typing this device no longer has) come last, as they were typed.
 */
export function typedText(rows: string[], typed: string[], manager = reader()): string {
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

/**
 * Those of the earlier edits that some typing builds on, and that those build on in turn:
 * it goes on after one, or stands beside or inside what one wrote.
 */
function needed(typed: string[], earlier: string[]): string[] {
	const read = (data: string) => {
		try {
			return Y.decodeUpdate(fromBase64(data)).structs.filter((s) => !(s instanceof Y.Skip));
		} catch {
			// Kept as it is, and builds on nothing (typedText).
			return [];
		}
	};
	type Structs = ReturnType<typeof read>;
	const before = (structs: Structs): Y.ID[] =>
		structs.flatMap((s) => {
			const ids = s.id.clock ? [Y.createID(s.id.client, s.id.clock - 1)] : [];
			if (s instanceof Y.Item)
				for (const id of [s.origin, s.rightOrigin, s.parent]) if (id instanceof Y.ID) ids.push(id);
			return ids;
		});
	const left = earlier.map((data) => ({ data, structs: read(data) }));
	const found = new Set<string>();
	for (let ids = typed.flatMap((t) => before(read(t))); ids.length;) {
		const next = left.filter(
			({ data, structs }) =>
				!found.has(data) &&
				structs.some(({ id, length }) =>
					ids.some(
						(x) => x.client === id.client && x.clock >= id.clock && x.clock < id.clock + length
					)
				)
		);
		for (const { data } of next) found.add(data);
		ids = next.flatMap(({ structs }) => before(structs));
	}
	return earlier.filter((data) => found.has(data));
}

/** Whether one text has every line of another, and not as a piece of longer words. */
const covers = (whole: string, part: string) =>
	part.split('\n').every((line) => {
		if (!line.trim()) return true;
		for (let at = whole.indexOf(line); at >= 0; at = whole.indexOf(line, at + 1)) {
			const cut = (i: number) =>
				/[\p{L}\p{N}\p{M}]$/u.test(whole.slice(Math.max(0, i - 2), i)) &&
				/^[\p{L}\p{N}\p{M}]/u.test(whole.slice(i, i + 2));
			if (!cut(at) && !cut(at + line.length)) return true;
		}
		return false;
	});

/** Two recovered texts of one place as one, or null when that would lose any of either. */
export function join(old: Recovered, next: Recovered): Recovered | null {
	if (old.file && next.file && old.file.bytes !== next.file.bytes) return null;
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
		...(next.file ? { file: next.file } : {}),
		ops: [...old.ops, ...next.ops],
		updates: [...old.updates, ...next.updates]
	};
}

/** How long it reads at a time before the page may do something else, in milliseconds. */
const AT_ONCE = 30;

/** Reads a person's fresh recovered text, oldest first. Returns how many had any. */
export async function readFresh(user: string): Promise<number> {
	// Only what is known of each at first: together they may be a notebook.
	const fresh: number[] = [];
	const places = new Map<string, number[]>();
	const placeOf = (r: Recovered) => `${r.ws} ${r.key}`;
	await recoveredDB.texts
		.where('user')
		.equals(user)
		.each((r) => {
			if (r.fresh) fresh.push(r.n!);
			places.set(placeOf(r), [...(places.get(placeOf(r)) ?? []), r.n!]);
		});
	fresh.sort((a, b) => a - b);
	const manager = fresh.length ? reader() : undefined;
	let kept = 0;
	while (fresh.length) {
		await recoveredDB.transaction('rw', recoveredDB.texts, async () => {
			const until = performance.now() + AT_ONCE;
			do {
				const r = await recoveredDB.texts.get(fresh.shift()!);
				// Another tab may have read it, or its person deleted it.
				if (!r?.fresh) continue;
				const others = (places.get(placeOf(r)) ?? []).filter((n) => n < r.n!);
				const before = others.length
					? (await recoveredDB.texts.bulkGet(others.sort((a, b) => a - b))).filter(
							(x): x is Recovered => !!x && !x.fresh
						)
					: [];
				if (await readOne(r, before, manager!)) kept++;
			} while (fresh.length && performance.now() < until);
		});
		await new Promise((go) => setTimeout(go));
	}
	return kept;
}

/** Reads one, and joins it to what was kept of the same place before. False when it holds nothing. */
async function readOne(r: Recovered, before: Recovered[], manager: MarkdownManager) {
	const { texts } = recoveredDB;
	let next: Recovered = { ...r, parts: r.parts.map((p) => ({ ...p })) };
	delete next.fresh;
	delete next.rows;
	if (r.updates.length) {
		// It may build on typing refused before it, or on none: after a refusal the note is
		// built again without it. What a restore of the server took is
		// not in what the next one took: each has all that was on the device by then.
		const isRestored = (x: Recovered) => x.ops.some((op) => op.startsWith('restored:'));
		const builds = isRestored(r) ? before.filter((x) => !isRestored(x)) : before;
		const typed = [
			...needed(
				r.updates,
				builds.flatMap((x) => x.updates)
			),
			...r.updates
		];
		const text = typedText(r.rows ?? [], typed, manager);
		if (text) {
			const same = next.parts.find((p) => p.label === 'Text');
			if (!same) next.parts.push({ label: 'Text', text });
			else if (!covers(same.text, text)) same.text = `${same.text}\n\n${text}`;
		}
	}
	// Typing that only took words out has none to keep.
	if (!next.parts.length && !next.file) {
		await texts.delete(r.n!);
		return false;
	}
	const last = before.at(-1);
	const joined = last && join(last, next);
	if (joined) {
		await texts.delete(r.n!);
		next = joined;
	}
	next.why ||= NO_REASON;
	await texts.put(next);
	return true;
}
