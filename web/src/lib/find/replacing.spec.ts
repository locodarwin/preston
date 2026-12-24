import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { blocksOfText, noteSchema } from '../components/history/read';
import { writeText } from '../livetext/write';
import { toBase64 } from '../sync/docs';
import { FRAGMENT } from '../sync/liveBody';
import { engine } from '../sync/engine.svelte';
import type { Row } from '../sync/replica.svelte';
import { CHANGED, lookThrough, mayHold, replaceInNote, type FoundIn } from './replacing';
import { textOfRows } from './unsent';

let ws = '';
const row = (entity: string, id: string, values: Record<string, unknown>) =>
	({
		...{ entity, id, values: { deleted_at: null, ...values } },
		clocks: Object.fromEntries(Object.keys(values).map((k) => [k, '0000000000001-0000-x']))
	}) as unknown as Row;
/** A note with its live document, as the server has it. */
function note(id: string, body: string, values: Record<string, unknown> = {}): Row[] {
	const doc = new Y.Doc();
	const schema = noteSchema();
	writeText(
		doc.getXmlFragment(FRAGMENT),
		schema.topNodeType.create(null, blocksOfText(body, schema))
	);
	const data = toBase64(Y.encodeStateAsUpdate(doc));
	const all = { subnotebook_id: null, title: id, body, aliases: [], tags: [], ...values };
	return [row('note', id, all), row('note_update', `u-${id}`, { note_id: id, data })];
}
const textOf = (id: string) => textOfRows(engine.replica(ws)!.noteUpdates(id));
const tide = { text: 'tide', matchCase: false, wholeWord: false };
async function look(query = tide): Promise<FoundIn[]> {
	let all: FoundIn[] = [];
	await lookThrough(ws, query, undefined, (f) => (all = f), new AbortController().signal);
	return all.sort((a, b) => a.note.id.localeCompare(b.note.id));
}
const every = (f: FoundIn) => new Set(f.places.keys());

beforeEach(() => {
	ws = `replace-${Math.random()}`;
	engine.user = 'ada';
});
afterEach(() => {
	engine.dropSample(ws);
	engine.user = null;
});

const TEXT =
	'# Tide\n\nThe **high tide**, [the tide](https://example.com/tide) and *ti*de.\n\n- [ ] Low tide\n\n| tide | b |\n| --- | --- |\n| 1 | 2 |';

describe('replacing across notes', () => {
	it('shows each place first, also where marks part the word', async () => {
		engine.sample(ws, [...note('a', TEXT), ...note('b', 'Nothing'), ...note('c', 'A tide')]);
		const [a, c] = await look();
		expect([a.note.id, a.places.length, c.note.id, c.places.length]).toEqual(['a', 6, 'c', 1]);
		expect(a.places[1]).toMatchObject({ before: 'The high ', match: 'tide' });
	});

	it('changes only the places picked, and takes exactly that back', async () => {
		engine.sample(ws, note('a', TEXT));
		const before = textOf('a');
		const [a] = await look();
		const some = await replaceInNote(ws, a, tide, 'water', new Set([1, 4]));
		expect(textOf('a')).toBe(
			before.replace('high tide', 'high water').replace('Low tide', 'Low water')
		);
		await some!();
		expect(textOf('a')).toBe(before);
	});

	it('changes all of them and no other word, mark, address or box', async () => {
		engine.sample(ws, note('a', TEXT));
		const before = textOf('a');
		const [a] = await look();
		await replaceInNote(ws, a, tide, 'water', every(a));
		expect(textOf('a')).toBe(
			before
				.replace('*ti*de', '*water*')
				.replace(/tide/gi, 'water')
				.replace('example.com/water', 'example.com/tide')
		);
		expect(await look()).toEqual([]);
	});

	it('leaves a note alone that has been changed since it was looked at', async () => {
		engine.sample(ws, note('a', TEXT));
		const [a] = await look();
		await replaceInNote(ws, a, tide, 'water', new Set([0]));
		const now = textOf('a');
		await expect(replaceInNote(ws, a, tide, 'sea', every(a))).rejects.toThrow(CHANGED);
		expect(textOf('a')).toBe(now);
	});

	it('changes no locked note', async () => {
		engine.sample(ws, note('a', 'A tide', { locked_by: 'ben' }));
		const [a] = await look();
		expect(a.fixed).toBe('locked');
		await expect(replaceInNote(ws, a, tide, 'sea', every(a))).rejects.toThrow('locked');
		expect(textOf('a').trim()).toBe('A tide');
	});
});

it.each([
	['The *ti*de', 'tide', true],
	['low\\_tide', 'low_tide', true],
	['<u>ti</u>de', 'tide', true],
	['caf&eacute;', 'café', true],
	['ebb', 'the tide', false],
	['ebb', '...', true]
])('%j may hold %j: %s', (markdown, query, may) => {
	expect(mayHold(markdown, query)).toBe(may);
});
