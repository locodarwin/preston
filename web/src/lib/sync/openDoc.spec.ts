// One document for two editors of a note: it stays open until both have left it.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { headless } from '../docs/headless';
import { openDoc } from './openDoc';
import { engine } from './engine.svelte';
import type { Row } from './replica.svelte';

const { lost } = vi.hoisted(() => ({ lost: [] as unknown[] }));
vi.mock('../recovered/lose', () => ({ loseWords: (...all: unknown[]) => lost.push(...all) }));

const ws = 'beside';
beforeEach(() => {
	engine.user = 'ada';
	const values = { title: 'Harbor', body: '', deleted_at: null, subnotebook_id: null };
	engine.sample(ws, [{ entity: 'note', id: 'n', values, clocks: {} } as unknown as Row]);
	lost.length = 0;
});
afterEach(() => {
	engine.dropSample(ws);
	engine.user = null;
});
const rows = () => engine.replica(ws)!.noteUpdates('n');

it('is one document for both, and saves what is typed after one has left', () => {
	const one = openDoc(ws, 'n', rows());
	const two = openDoc(ws, 'n', rows());
	expect(two.doc).toBe(one.doc);
	const [left, right] = [headless(one.doc.ydoc), headless(two.doc.ydoc)];
	left.type('The tide turns');
	right.editor.commands.setTextSelection({ from: 1, to: 5 });
	right.press('Backspace');
	right.close();
	two.leave();
	two.leave();
	expect(rows()).toHaveLength(1);
	left.type('.');
	left.close();
	one.leave();
	expect(rows()).toHaveLength(2);
	expect(lost).toEqual([]);

	const again = openDoc(ws, 'n', rows());
	expect(again.doc).not.toBe(one.doc);
	expect(headless(again.doc.ydoc).text()).toBe('tide turns.');
	again.leave();
});

it('has one cursor, which only the one that set it takes away', () => {
	const one = openDoc(ws, 'n', rows());
	const two = openDoc(ws, 'n', rows());
	const said = () => one.presence.awareness.getLocalState()?.cursor;
	one.awareness.setLocalStateField('cursor', 1);
	expect(two.awareness.getLocalState()?.cursor).toBeNull();
	two.awareness.setLocalStateField('cursor', null);
	expect(said()).toBe(1);
	two.awareness.setLocalStateField('cursor', 2);
	one.leave();
	expect(said()).toBe(2);
	two.leave();
});

it('is made anew for both when what was typed is refused', () => {
	const one = openDoc(ws, 'n', rows());
	const two = openDoc(ws, 'n', rows());
	one.leave(true);
	const next = openDoc(ws, 'n', rows());
	two.leave(true);
	expect(next.doc).not.toBe(one.doc);
	expect(openDoc(ws, 'n', rows()).doc).toBe(next.doc);
});
