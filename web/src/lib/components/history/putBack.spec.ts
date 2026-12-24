// What the history writes back into a note: all of an earlier version, or one paragraph.
import { beforeEach, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import type { DocRow } from '../../sync/docRows';
import { noteRows } from '../../sync/testNote';

const rows: DocRow[] = [];
const kept: { restore?: boolean }[] = [];
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('../../sync/openTexts', async (actual) => ({
	...(await actual<object>()),
	saveTyping: () => {}
}));
vi.mock('../../sync/data', () => ({
	replicaOf: () => ({ noteUpdates: () => noteRows(rows), note: () => ({ body: 'Some' }) })
}));
vi.mock('../../sync/engine.svelte', () => ({
	engine: {
		mutate: async (
			_: string,
			__: string,
			id: string,
			{ data }: { data: string },
			opts: { restore?: boolean }
		) => {
			rows.push({ id, data });
			kept.push(opts);
		}
	}
}));

const { toBase64 } = await import('../../sync/docs');
const { FRAGMENT } = await import('../../sync/liveBody');
const { writeText } = await import('../../livetext/write');
const { noteSchema, blocksOfText } = await import('./read');
const { putText, textNow } = await import('./putBack');
const { compare, findAgain } = await import('./compare');

const reads = () => textNow('w', 'n')!.map((b) => b.textContent);
/** Someone makes the note's text this, on another device. */
function writes(...paragraphs: string[]) {
	const doc = new Y.Doc();
	for (const r of rows)
		Y.applyUpdate(
			doc,
			Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0))
		);
	const had = Y.encodeStateVector(doc);
	const blocks = blocksOfText(paragraphs.join('\n\n'));
	writeText(doc.getXmlFragment(FRAGMENT), noteSchema().topNodeType.create(null, blocks));
	rows.push({ id: `r${rows.length}`, data: toBase64(Y.encodeStateAsUpdate(doc, had)) });
}
beforeEach(() => {
	rows.length = kept.length = 0;
});

const THEN = [
	'The ferry came in at six.',
	'She counted the lamps along the quay.',
	'Nobody had waited for her.'
];
/** Puts back what the row at `at` of the comparison with now is about. */
function putRow(at: number) {
	const then = blocksOfText(THEN.join('\n\n'));
	const was = textNow('w', 'n')!;
	const row = compare(then, was).rows.filter((r) => r.kind !== 'same')[at];
	return (meanwhile = () => {}) => {
		meanwhile();
		return putText('w', 'n', THEN.join('\n\n'), (rows, now) => findAgain(row, was, rows, now));
	};
}

it('puts one paragraph back where it was, with the rest as it is, and takes that back', async () => {
	const NOW = ['The ferry came in at nine.', 'Then the rain began.', THEN[2], 'It was late.'];
	writes(...NOW);
	// The paragraph that is gone.
	const undo = await putRow(1)();
	expect(reads()).toEqual([NOW[0], THEN[1], ...NOW.slice(1)]);
	// The text as it was until then stays in the history.
	expect(kept).toEqual([{ undoable: false, restore: true }]);
	// What is written meanwhile, elsewhere, is not taken back with it.
	writes(...reads(), 'The end.');
	expect(await undo!()).toBe(true);
	expect(reads()).toEqual([...NOW, 'The end.']);
	expect(await undo!()).toBe(false);
});

it('puts back a paragraph that was written over, and one is as good as gone when it was changed', async () => {
	writes('The ferry came in at nine.', THEN[1], THEN[2]);
	const put = putRow(0);
	const undo = await put(() => writes('The ferry came in at nine.', THEN[1], THEN[2], 'More.'));
	expect(reads()).toEqual([...THEN, 'More.']);
	await undo!();
	expect(reads()[0]).toBe('The ferry came in at nine.');
	// Someone writes in that very one before the button is pressed: their words are not taken.
	const theirs = ['The ferry came in at nine, they said.', THEN[1], THEN[2], 'More.'];
	expect(await putRow(0)(() => writes(...theirs))).toBeNull();
	expect(reads()).toEqual(theirs);
});
