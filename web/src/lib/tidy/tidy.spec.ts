import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { toBase64 } from '../sync/docRows';
import { engine } from '../sync/engine.svelte';
import { FRAGMENT } from '../sync/liveBody';
import type { Row } from '../sync/replica.svelte';
import { largestFiles, oldVersions, sizeOf, unusedFiles } from './space';
import { dropEmpty, emptyNotes, lostIn } from './tidy';
import { untidy, type Untidy } from './untidy';

vi.mock('./untidy', () => ({ untidy: vi.fn() }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CLOCK = '0001790000000-0000-a';
let made: string[] = [];
function device(rows: Row[]) {
	const ws = `tidy-${Math.random()}`;
	engine.sample(ws, rows);
	made.push(ws);
	return ws;
}
afterEach(() => (made = []));

const row = (entity: Row['entity'], rowId: string, values: Row['values']): Row => ({
	entity,
	id: rowId,
	values: { deleted_at: null, ...values },
	clocks: { created_by: CLOCK }
});
const note = (n: number, more: Row['values'] = {}) =>
	row('note', id(n), {
		title: '',
		body: '',
		aliases: [],
		tags: [],
		subnotebook_id: null,
		parent_id: null,
		picture_id: null,
		locked_by: null,
		day: null,
		sort_key: `a${n}`,
		created_by: 'me',
		...more
	});
const file = (n: number, sizes: number[], more: Row['values'] = {}) => [
	row('file', id(n), { name: `f${n}.txt`, subnotebook_id: null, folder_id: null, ...more }),
	...sizes.map((size, i) =>
		row('file_version', id(n * 100 + i), {
			file_id: id(n),
			number: i + 1,
			mime: 'text/plain',
			size,
			uploaded_by: 'me'
		})
	)
];
const says = (more: Partial<Untidy>): Untidy => ({
	links: [],
	files: [],
	empty_notes: [],
	...more
});
const typed = (n: number, noteId: string, text: string) => {
	const doc = new Y.Doc();
	const p = new Y.XmlElement('paragraph');
	p.push([new Y.XmlText(text)]);
	doc.getXmlFragment(FRAGMENT).push([p]);
	return row('note_update', id(n), {
		note_id: noteId,
		data: toBase64(Y.encodeStateAsUpdate(doc))
	});
};

describe('what is lost', () => {
	it('names each link by its words, and what it led to', () => {
		const ws = device([
			note(1, {
				body: `See [the \\[old\\] plan](/notes?note=${id(8)}) and [this](/notes?note=${id(2)})`
			}),
			note(2)
		]);
		const lost = lostIn(
			ws,
			says({
				links: [
					{ note_id: id(1), target_id: id(8), in_trash: false },
					// Brought back here since the server was asked, and one from a note not here.
					{ note_id: id(1), target_id: id(2), in_trash: true },
					{ note_id: id(9), target_id: id(8), in_trash: false }
				]
			})
		);
		expect(lost.map((l) => [l.note.id, l.words, l.inTrash])).toEqual([
			[id(1), 'the [old] plan', false]
		]);
	});

	it('without a connection, says what this device has in the trash, and guesses nothing', () => {
		const ws = device([
			note(1, {
				body: `[binned](/notes?note=${id(2)}) [never here](/notes?note=${id(7)}) [there](/notes?note=${id(3)})`
			}),
			note(2, { deleted_at: '2026-12-01T00:00:00Z' }),
			note(3),
			...file(5, [1], { deleted_at: '2026-12-01T00:00:00Z' }),
			row('note_file', id(6), { note_id: id(3), file_id: id(5) })
		]);
		expect(lostIn(ws, null).map((l) => [l.kind, l.words])).toEqual([
			['note', 'binned'],
			['file', 'f5.txt']
		]);
	});
});

describe('empty notes', () => {
	it('are only those that this device finds nothing in either', () => {
		const ws = device([
			note(1),
			note(2, { title: 'Boats' }),
			note(3, { tags: ['boats'] }),
			note(4, { day: '2026-12-22' }),
			note(5),
			typed(50, id(5), 'Typed here, and not sent yet'),
			note(6),
			note(7, { parent_id: id(6), title: 'Under it' }),
			note(8, { body: 'Words whose text has not come yet' }),
			note(9, { deleted_at: '2026-12-01T00:00:00Z' }),
			note(10),
			typed(51, id(10), '  '),
			note(11),
			row('note_update', id(52), { note_id: id(11), data: 'AAAA' })
		]);
		const all = Array.from({ length: 13 }, (_, i) => id(i + 1));
		expect(emptyNotes(ws, says({ empty_notes: all })).map((n) => n.id)).toEqual([
			id(1),
			id(10),
			id(11)
		]);
		expect(emptyNotes(ws, null)).toEqual([]);
	});

	it('are found among thousands without a wait', () => {
		const ws = device(Array.from({ length: 5000 }, (_, i) => note(i)));
		const all = Array.from({ length: 5000 }, (_, i) => id(i));
		const from = performance.now();
		expect(emptyNotes(ws, says({ empty_notes: all }))).toHaveLength(5000);
		// It was 12 seconds when each looked through all the others.
		expect(performance.now() - from).toBeLessThan(1500);
	});

	it('go as one step, with one undo, and only those still empty when asked again', async () => {
		const ws = device([note(1), note(2), note(3)]);
		const listed = emptyNotes(ws, says({ empty_notes: [id(1), id(2), id(3)] }));
		vi.mocked(untidy).mockResolvedValueOnce(says({ empty_notes: [id(1), id(3)] }));
		const sent = vi.spyOn(engine, 'mutate');
		const { count, undo } = await dropEmpty(ws, listed);
		expect(count).toBe(2);
		for (const call of sent.mock.calls)
			expect(call[4]).toMatchObject({ ifBlank: true, keepHistory: true });
		sent.mockRestore();
		const live = () => [1, 2, 3].filter((n) => engine.replica(ws)!.isLive(id(n)));
		expect(live()).toEqual([2]);
		await undo();
		expect(live()).toEqual([1, 2, 3]);
	});

	it('stay where they are without a connection', async () => {
		const ws = device([note(1)]);
		vi.mocked(untidy).mockRejectedValueOnce(new Error('offline'));
		await expect(dropEmpty(ws, [engine.replica(ws)!.note(id(1))!])).rejects.toThrow();
		expect(engine.replica(ws)!.isLive(id(1))).toBe(true);
	});
});

describe('what takes up room', () => {
	it('sums all versions of a file, and its old ones apart', () => {
		const ws = device([
			...file(1, [10, 20, 5]),
			...file(2, [30]),
			...file(3, [99], { checked_out_by: 'someone else' }),
			note(4),
			row('note_file', id(40), { note_id: id(4), file_id: id(2) })
		]);
		const all = largestFiles(ws);
		// What someone else has checked out isn't this person's to delete.
		expect(all.map((t) => [t.file.name, t.size])).toEqual([
			['f1.txt', 35],
			['f2.txt', 30]
		]);
		const old = oldVersions(all);
		expect(old.map((t) => [t.file.name, t.versions.map((v) => v.number)])).toEqual([
			['f1.txt', [2, 1]]
		]);
		expect(sizeOf(old)).toBe(30);
		// A note here has come to use the second since the server was asked.
		const unused = (files: string[]) =>
			unusedFiles(ws, all, { files, versions: [] }).map((t) => t.file.name);
		expect(unused([])).toEqual(['f1.txt']);
		expect(unused([id(1)])).toEqual([]);
	});
});
