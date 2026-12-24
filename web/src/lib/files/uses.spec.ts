import { afterEach, describe, expect, it, vi } from 'vitest';
import { engine } from '../sync/engine.svelte';
import type { Row } from '../sync/replica.svelte';
import { filesInUse, isUsedHere, notesUsing, versionsInUse } from './uses';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const row = (entity: Row['entity'], n: number, values: Row['values']): Row => ({
	entity,
	id: id(n),
	values: { deleted_at: null, ...values },
	clocks: { created_by: '0001790000000-0000-a' }
});
const note = (n: number, body = '', more: Row['values'] = {}) =>
	row('note', n, {
		...{ title: '', body, tags: [], aliases: [], subnotebook_id: null, unfiled_by: 'me' },
		...{ parent_id: null, day: null, ...more }
	});
const link = (n: number) => `[f](/files?file=${id(n)})`;
const FILE = 100;
const OLD = 101;
const rows = [
	row('file', FILE, { name: 'plan.txt', subnotebook_id: null, folder_id: null }),
	row('file_version', OLD, { file_id: id(FILE), number: 1, size: 1 }),
	row('file_version', 102, { file_id: id(FILE), number: 2, size: 1 })
];
const GONE = '2026-12-01T00:00:00Z';

const said = vi.fn();
vi.mock('../api/client', () => ({ api: { GET: () => null }, call: () => said() }));

let ws: string;
function device(...more: Row[]) {
	ws = `uses-${Math.random()}`;
	engine.sample(ws, [...rows, ...more]);
}
const file = () => engine.replica(ws)!.file(id(FILE))!;
const versions = () => engine.replica(ws)!.fileVersions(id(FILE));
afterEach(() => {
	engine.dropSample(ws);
	said.mockReset();
});

describe('what uses a file', () => {
	it('is every note that has it, whichever way', () => {
		device(
			...[note(1), row('note_file', 11, { note_id: id(1), file_id: id(FILE) })],
			note(2, `See ${link(FILE)}.`),
			note(3, `![f](/api/v1/notebooks/x/file-versions/${id(OLD)}/file)`),
			...[note(4), row('note_field', 14, { note_id: id(4), name: 'Plan', value: link(FILE) })],
			...[note(5), row('note_comment', 15, { note_id: id(5), body: link(FILE) })],
			note(6, link(99)),
			note(7, link(FILE), { deleted_at: GONE })
		);
		expect(notesUsing(ws, id(FILE)).sort()).toEqual([1, 2, 3, 4, 5].map(id));
	});

	it('is also what shows no note: one in the trash, a template, a field taken off', () => {
		for (const r of [
			note(1, link(FILE), { deleted_at: GONE }),
			row('note_template', 2, { name: 'Day', body: link(FILE) }),
			row('note_field', 3, { note_id: id(9), value: link(FILE), deleted_at: GONE }),
			row('subnotebook', 4, { name: 'House', description: link(FILE) })
		]) {
			device(r);
			expect(notesUsing(ws, id(FILE)), r.entity).toEqual([]);
			expect(isUsedHere(ws, id(FILE)), r.entity).toBe(true);
			engine.dropSample(ws);
		}
		device(note(1, `The file is ${id(FILE)}`));
		expect(isUsedHere(ws, id(FILE))).toBe(false);
	});

	it('goes with the text that named it', () => {
		device(note(1, link(FILE)));
		const { values, clocks } = note(1, 'Not any more');
		engine.replica(ws)!.remote('note', id(1), values, { body: '0001790000001-0000-a', ...clocks });
		expect(notesUsing(ws, id(FILE))).toEqual([]);
	});
});

describe('before a file is deleted', () => {
	it('says nothing when nobody uses it', async () => {
		device();
		said.mockResolvedValue({ files: [], versions: [] });
		expect(await filesInUse(ws, [file()])).toBeNull();
		expect(await versionsInUse(ws, versions())).toBeNull();
	});

	it('says where it is used here, and what only the server knows', async () => {
		device(note(1, link(FILE)));
		said.mockResolvedValue({ files: [], versions: [id(OLD)] });
		expect(await filesInUse(ws, [file()])).toEqual({
			...{ used: [{ name: 'plan.txt', notes: 1 }], of: 1 },
			...{ what: 'file', isKnown: true }
		});
		expect((await versionsInUse(ws, versions()))?.used.map((u) => u.name)).toEqual(['Version 1']);
	});

	it('says that it is not known when the server can’t be asked, or takes too long', async () => {
		device();
		said.mockRejectedValue(new Error('offline'));
		expect(await filesInUse(ws, [file()])).toMatchObject({ used: [], isKnown: false });
		vi.useFakeTimers();
		said.mockReturnValue(new Promise(() => {}));
		const asked = versionsInUse(ws, versions());
		await vi.advanceTimersByTimeAsync(5_000);
		expect(await asked).toMatchObject({ used: [], of: 2, isKnown: false });
		vi.useRealTimers();
	});
});
