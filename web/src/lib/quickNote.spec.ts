import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { quickNote, quickNotes } from './quickNote.svelte';
import { session } from './session.svelte';
import { engine } from './sync/engine.svelte';
import { ui } from './ui.svelte';

let ws = '';
beforeEach(() => {
	ws = `quick-${Math.random()}`;
	engine.user = 'ada';
	engine.sample(ws, []);
	vi.spyOn(session, 'notebook', 'get').mockImplementation(() => ({ id: ws }) as never);
});
afterEach(() => {
	for (const s of quickNotes.list) quickNotes.drop(s);
	ui.close();
	engine.dropSample(ws);
	engine.user = null;
	vi.restoreAllMocks();
});

it('opens in the notebook that is open, and makes nothing yet', () => {
	quickNote();
	expect(ui.overlay).toBe('quick');
	expect(quickNotes.list.map((s) => s.ws)).toEqual([ws]);
	expect(engine.replica(ws)!.rows.size).toBe(0);
});

it('opens one, however often it is asked', () => {
	quickNote();
	quickNote();
	expect(quickNotes.list).toHaveLength(1);
});

it('does nothing before the notebook is on this device', () => {
	engine.dropSample(ws);
	quickNote();
	expect(ui.overlay).toBeNull();
	expect(quickNotes.list).toEqual([]);
});
