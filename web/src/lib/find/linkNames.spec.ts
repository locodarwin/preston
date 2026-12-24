import kept from '../../../../shared/doc-random.json';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { blocksOfText, noteSchema } from '../components/history/read';
import { renderCases } from '../docs/vectors';
import { writeText } from '../livetext/write';
import { toBase64 } from '../sync/docs';
import { FRAGMENT } from '../sync/liveBody';
import { engine } from '../sync/engine.svelte';
import type { Row } from '../sync/replica.svelte';
import { linkNames } from './linkNames';
import { MOVED_ON } from './unlinked';
import { textOfRows } from './unsent';
import { unlinkedIn } from './unlinkedIn';

const FRAME = '11111111-1111-4111-8111-111111111111';
const TEXT = `See the **Cold** frame, [the cold frame](https://example.com/a) and a cold frame.

- [ ] Paint the cold frame
- \`cold frame\`

> Glass &lt;for it&gt;
`;
let ws = '';
const row = (entity: string, id: string, values: Record<string, unknown>, at = '1') =>
	({
		...{ entity, id, values: { deleted_at: null, ...values } },
		clocks: Object.fromEntries(Object.keys(values).map((k) => [k, `000000000000${at}-0000-x`]))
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
	return [row('note', id, all, '2'), row('note_update', `u-${id}`, { note_id: id, data })];
}
const frame = row('note', FRAME, {
	...{ subnotebook_id: null, title: 'Cold frame', body: '', aliases: [], tags: [] }
});
const textOf = (id: string) => textOfRows(engine.replica(ws)!.noteUpdates(id));
const look = async () => (await unlinkedIn(ws, FRAME, new AbortController().signal))!;
/** The places shown, but only these of them. */
const shown = async (...which: number[]) =>
	(await look()).map((p) => p.place).filter((p) => which.includes(p.nth));
const said = async () =>
	(await look()).map((p) => p.parts.map((x) => (x.hit ? `[${x.text}]` : x.text)).join(''));

beforeEach(() => {
	ws = `link-${Math.random()}`;
	engine.user = 'ada';
});
afterEach(() => {
	engine.dropSample(ws);
	engine.user = null;
});

describe('a name without a link', () => {
	it('is found with the words around it, but not in the note itself', async () => {
		const itself = { ...frame, values: { ...frame.values, body: 'The cold frame is here.' } };
		engine.sample(ws, [itself as Row, ...note('a', TEXT), ...note('b', 'Nothing. Scold framed.')]);
		expect(await said()).toEqual([
			'See the [Cold frame], the cold frame and a cold frame.',
			'…the cold frame and a [cold frame].',
			'Paint the [cold frame]'
		]);
	});

	it('is linked in that one place, the rest letter for letter as it was, and back', async () => {
		engine.sample(ws, [frame, ...note('a', TEXT)]);
		const before = textOf('a');
		const { linked, undo } = (await linkNames(ws, 'a', FRAME, await shown(1)))!;
		expect(linked).toBe(1);
		expect(textOf('a')).toBe(
			before.replace('and a cold frame.', `and a [cold frame](/notes?note=${FRAME}).`)
		);
		expect(engine.replica(ws)!.noteUpdates('a')).toHaveLength(2);
		expect(await said()).toHaveLength(2);
		// It writes the marks of that place alone: no letter is taken away or put again.
		const [made] = engine
			.replica(ws)!
			.noteUpdates('a')
			.filter((r) => r.id !== 'u-a');
		const data = made.values.data as string;
		const { structs, ds } = Y.decodeUpdate(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
		expect(ds.clients.size).toBe(0);
		expect(structs.map((s) => (s as Y.Item).content.constructor.name)).toEqual([
			'ContentFormat',
			'ContentFormat'
		]);
		expect(await undo()).toBe(true);
		expect(textOf('a')).toBe(before);
		expect(await undo()).toBe(false);
	});

	it('is linked in all places at once, bold and all', async () => {
		engine.sample(ws, [frame, ...note('a', TEXT)]);
		const did = await linkNames(ws, 'a', FRAME, await shown(0, 1, 2));
		expect(did!.linked).toBe(3);
		const to = `(/notes?note=${FRAME})`;
		const now = textOf('a');
		expect(now).toMatch(/^See the (\*\*\[Cold\]|\[\*\*Cold\*\*)/);
		expect(now).toContain(`the cold frame](https://example.com/a) and a [cold frame]${to}.`);
		expect(now).toContain(`- [ ] Paint the [cold frame]${to}`);
		expect(await said()).toEqual([]);
	});

	it('is left alone when the text has changed since', async () => {
		engine.sample(ws, [frame, ...note('a', TEXT)]);
		await expect(linkNames(ws, 'a', FRAME, [{ ...(await shown(1))[0], count: 2 }])).rejects.toThrow(
			MOVED_ON
		);
		expect(engine.replica(ws)!.noteUpdates('a')).toHaveLength(1);
	});

	it('is never another place than the one that was shown', async () => {
		engine.sample(ws, [frame, ...note('a', 'Sold the cold frame.\n\nMend the cold frame.')]);
		const [first] = await shown(0);
		// As many places as before, but the first is another now.
		engine.sample(ws, [frame, ...note('a', 'Mend the cold frame.\n\nA new cold frame.')]);
		await expect(linkNames(ws, 'a', FRAME, [first])).rejects.toThrow(MOVED_ON);
		expect(engine.replica(ws)!.noteUpdates('a')).toHaveLength(1);
	});

	it('is linked where it can be when another of them is not what was shown', async () => {
		engine.sample(ws, [frame, ...note('a', 'Sold the cold frame.\n\nMend the cold frame.')]);
		const both = await shown(0, 1);
		engine.sample(ws, [frame, ...note('a', 'Lost the cold frame.\n\nMend the cold frame.')]);
		const did = await linkNames(ws, 'a', FRAME, both);
		expect(did).toMatchObject({ linked: 1, left: 1 });
		expect(textOf('a')).toBe(
			`Lost the cold frame.\n\nMend the [cold frame](/notes?note=${FRAME}).`
		);
	});

	it('is linked in a table, and at the end of a line with a space or a picture', async () => {
		const table = '| Thing | Where |\n| --- | --- |\n| The cold frame | by a cold frame, new |';
		engine.sample(ws, [frame, ...note('a', `${table}\n\nA cold frame ![](/x.png)`)]);
		expect(await said()).toEqual(['The [cold frame]', 'by a [cold frame], new', 'A [cold frame]']);
		const did = await linkNames(ws, 'a', FRAME, await shown(1, 2));
		expect(did).toMatchObject({ linked: 2, left: 0 });
		expect(await said()).toEqual(['The [cold frame]']);
	});

	it("is not offered where there can be no link: in a fold's title", async () => {
		const fold =
			'<details>\n<summary>The cold frame</summary>\n\nA cold frame inside.\n\n</details>';
		engine.sample(ws, [frame, ...note('a', fold)]);
		expect(await said()).toEqual(['A [cold frame] inside.']);
		const did = await linkNames(ws, 'a', FRAME, await shown(0));
		expect(did!.linked).toBe(1);
		expect(textOf('a')).toContain(`A [cold frame](/notes?note=${FRAME}) inside.`);
	});

	it('is shown in a locked note, and never linked there', async () => {
		engine.sample(ws, [frame, ...note('a', 'A cold frame.', { locked_by: 'ben' })]);
		expect(await said()).toEqual(['A [cold frame].']);
		await expect(linkNames(ws, 'a', FRAME, await shown(0))).rejects.toThrow('locked');
		expect(engine.replica(ws)!.noteUpdates('a')).toHaveLength(1);
	});

	it('is not found in what is out of sight or in the trash, nor for a note that is', async () => {
		const gone = { deleted_at: '2026-01-01T00:00:00Z' };
		engine.sample(ws, [frame, ...note('a', 'A cold frame.', gone)]);
		expect(await said()).toEqual([]);
		engine.sample(ws, [
			{ ...frame, values: { ...frame.values, ...gone } } as Row,
			...note('b', 'A cold frame.')
		]);
		expect(await said()).toEqual([]);
	});
});

// Read from the Markdown to show them and from the live document to link them, the places
// must be the same ones, whatever kind of text they are in.
it('is linked wherever it is shown, in every kind of document, and back', async () => {
	const schema = noteSchema();
	const documents = [
		...renderCases(),
		...kept.map((k) => ({ name: `random ${k.seed}`, json: k.json }))
	];
	const wrong: string[] = [];
	let links = 0;
	for (const { name, json } of documents) {
		const doc = schema.nodeFromJSON(json);
		const ydoc = new Y.Doc();
		writeText(ydoc.getXmlFragment(FRAGMENT), doc);
		const data = toBase64(Y.encodeStateAsUpdate(ydoc));
		const update = row('note_update', 'u', { note_id: 'a', data });
		const body = textOfRows([update]);
		const text = doc.textBetween(0, doc.content.size, '\n', ' ');
		const words = text.match(/[\p{L}\p{N}\p{M}]{3,}/gu) ?? [];
		const pairs = text.match(/\p{L}[\p{L}\p{N}]*[^\n]{1,3}[\p{L}\p{N}]{2,}/gu) ?? [];
		for (const title of new Set([...words, ...pairs.slice(0, 8)])) {
			ws = `every-${Math.random()}`;
			const values = { subnotebook_id: null, body: '', aliases: [], tags: [] };
			const named = row('note', FRAME, { ...values, title });
			engine.sample(ws, [named, row('note', 'a', { ...values, title: 'A', body }, '2'), update]);
			const all = await look();
			if (all.length) {
				try {
					const did = (await linkNames(
						ws,
						'a',
						FRAME,
						all.map((p) => p.place)
					))!;
					if (did.linked !== all.length || (await look()).length) wrong.push(`${name}: ${title}`);
					links += did.linked;
					await did.undo();
					if (textOf('a') !== body) wrong.push(`${name}: ${title}, undone`);
				} catch (err) {
					wrong.push(`${name}: ${title}: ${(err as Error).message}`);
				}
			}
			engine.dropSample(ws);
		}
	}
	expect(wrong).toEqual([]);
	expect(links).toBeGreaterThan(1000);
}, 60_000);
