// A drawing made or changed on this device that can't be saved in its place: Recovered
// text holds a picture of it and its words, and not only where in the note it was.
import 'fake-indexeddb/auto';
import * as Y from 'yjs';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Entity, Values } from '../sync/entities';
import { Clock } from '../sync/hlc';
import { Replica, type Op } from '../sync/replica.svelte';
import { toBase64 } from '../sync/docs';
import { keep } from './keep';
import { readFresh } from './read';
import { recoveredDB, recoveredFor, textOf } from './store';

let isBroken = false;
vi.mock('../drawingPaint', () => ({
	pictureOf: async (_: string, shapes: { id: string; box: { x: number } }[], name: string) => {
		if (isBroken) throw new Error('no canvas');
		return `<svg>${name}: ${shapes.map((s) => `${s.id}@${s.box.x}`).join(' ')}</svg>`;
	}
}));

const ws = 'w1';
let replica: Replica;
/** What this person wrote and the server never had. */
let unsent: Op[];
const mine = (entity: Entity, id: string, fields: Values) =>
	void unsent.push(replica.local(entity, id, fields));
let clock = 0;
const theirs = (entity: Entity, id: string, fields: Values) => {
	const at = `${1_793_237_300_000 + clock++}-0000-elsewhere`;
	replica.remote(entity, id, fields, Object.fromEntries(Object.keys(fields).map((k) => [k, at])));
};
const box = (x: number, y = 0) => ({ x, y, w: 10, h: 10 });
const shape = (x: number, text = '', drawing = 'dr') => ({
	...{ note_id: 'hose', drawing_id: drawing, kind: 'rect', sort_key: `a${x}` },
	...{ box: box(x), text, deleted_at: null }
});
async function kept() {
	await keep(
		'ada',
		ws,
		unsent.map((op) => ({ op, why: 'Gone.' })),
		replica
	);
	await readFresh('ada');
	return (await recoveredFor('ada')).map((r) => ({
		kind: r.kind,
		name: r.name,
		says: textOf(r),
		file: r.file && [r.file.name, r.file.mime, r.file.bytes]
	}));
}

beforeEach(async () => {
	await recoveredDB.texts.clear();
	[unsent, isBroken] = [[], false];
	replica = new Replica(ws, new Clock('here'));
	theirs('note', 'hose', { title: 'Hose', deleted_at: null });
	vi.spyOn(console, 'warn').mockImplementation(() => {});
});

it('that was begun here is kept whole, once, with its words as they are read', async () => {
	mine('note_drawing', 'dr', { note_id: 'hose', name: 'Garden', made_by: 'ada', deleted_at: null });
	mine('drawing_shape', 's1', shape(40, 'Tap'));
	mine('drawing_shape', 's2', shape(20, 'Shed'));
	mine('drawing_shape', 's3', shape(60, 'Not this'));
	mine('drawing_shape', 's1', { box: box(10) });
	mine('drawing_shape', 's3', { deleted_at: new Date().toISOString() });
	expect(await kept()).toEqual([
		{
			kind: 'drawing',
			name: 'Hose',
			says: 'Name:\nGarden\n\nText:\nTap\nShed',
			file: ['Garden.svg', 'image/svg+xml', '<svg>Garden: s2@20 s1@10</svg>']
		}
	]);
});

it('that they began before is kept with what was sent of it', async () => {
	theirs('note_drawing', 'dr', { note_id: 'hose', name: '', made_by: 'ada', deleted_at: null });
	theirs('drawing_shape', 's1', shape(10));
	mine('drawing_shape', 's2', shape(20));
	const [{ file, says }] = await kept();
	expect(file).toEqual(['Drawing.svg', 'image/svg+xml', '<svg>: s1@10 s2@20</svg>']);
	expect(says).toBe('');
});

it('of someone else’s is kept as far as they changed it', async () => {
	theirs('note_drawing', 'dr', { note_id: 'hose', name: 'Map', made_by: 'bo', deleted_at: null });
	theirs('drawing_shape', 's1', shape(10, 'Theirs'));
	theirs('drawing_shape', 's2', shape(20, 'Moved'));
	mine('drawing_shape', 's2', { box: box(90) });
	const [{ file, says }] = await kept();
	expect(file?.[2]).toBe('<svg>: s2@90</svg>');
	expect(says).toBe('Moved');
});

it('of which only words are left is kept as words', async () => {
	// The shape went with its note, just before what was typed in it was saved.
	mine('drawing_shape', 's9', { drawing_id: 'gone', note_id: 'hose', text: 'By the bridge' });
	replica.rows.clear();
	theirs('note', 'hose', { title: 'Hose', deleted_at: null });
	expect(await kept()).toEqual([
		{ kind: 'drawing', name: 'Hose', says: 'By the bridge', file: undefined }
	]);
});

it('that can’t be drawn is kept as words', async () => {
	isBroken = true;
	mine('drawing_shape', 's1', shape(10, 'Shed'));
	expect(await kept()).toMatchObject([{ says: 'Shed', file: undefined }]);
});

it('that only lost something is not kept', async () => {
	theirs('note_drawing', 'dr', { note_id: 'hose', name: 'Map', made_by: 'bo', deleted_at: null });
	theirs('drawing_shape', 's1', shape(10, 'Theirs'));
	mine('drawing_shape', 's1', { deleted_at: new Date().toISOString() });
	mine('note_drawing', 'dr', { grid: false });
	expect(await kept()).toEqual([]);
});

it('is named in the text it was in, in place of the marker for it', async () => {
	const doc = new Y.Doc();
	const [p, drawing] = [new Y.XmlElement('paragraph'), new Y.XmlElement('drawingEmbed')];
	p.insert(0, [new Y.XmlText('Ships.')]);
	drawing.setAttribute('id', '7f3a91c2-6a0e-4d1b-9c55-2e8b7d10f4aa');
	drawing.setAttribute('name', 'Garden');
	doc.getXmlFragment('default').push([p, drawing]);
	const data = toBase64(Y.encodeStateAsUpdate(doc));
	mine('note_update', 'u1', { note_id: 'hose', data, deleted_at: null });
	expect(await kept()).toMatchObject([{ kind: 'note', says: 'Ships.\n\n(Drawing: Garden)' }]);
});
