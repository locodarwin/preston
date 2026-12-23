import { describe, expect, it } from 'vitest';
import { effective } from './bindings';
import { conflicts, swap, swapConflicts } from './conflicts';

const map = effective({});
const kinds = (id: Parameters<typeof conflicts>[1], b: string) =>
	conflicts(map, id, b).map((c) => c.kind);

describe('conflicts', () => {
	it('keeps reserved keys for the browser and the system', () => {
		const [c] = conflicts(map, 'note.quick', 'Mod+w');
		expect(c.kind).toBe('reserved');
		expect(c.message).toBe("Ctrl+W closes the browser tab; Preston can't use it.");
		expect(kinds('note.quick', 'Mod+l')).toEqual(['reserved']);
		expect(kinds('note.quick', 'Tab')).toEqual(['reserved']);
		expect(kinds('go.trash', 'g Escape')).toContain('reserved');
	});

	it('reserves Alt and the side arrows anywhere, but not on a note', () => {
		expect(kinds('go.trash', 'Alt+ArrowLeft')[0]).toBe('reserved');
		expect(kinds('note.move-out', 'Alt+ArrowLeft')).toEqual([]);
		expect(kinds('note.move-out', 'Shift+Space')).toEqual([]);
		// Selecting has it, and can give it up.
		expect(kinds('note.move-out', 'Space')).toEqual(['same-scope']);
		expect(kinds('go.trash', 'Space')[0]).toBe('reserved');
	});

	it("finds a command's own fixed key, which it always has", () => {
		const [c] = conflicts(map, 'note.next', 'ArrowDown');
		expect(c).toMatchObject({ kind: 'fixed', other: 'note.next' });
		expect(c.message).toBe("Down arrow is always one of “Next note”'s keys already.");
	});

	it('refuses a sequence on a focused note', () => {
		expect(kinds('note.lock', 'g x')).toEqual(['sequence']);
	});

	it("keeps another command's fixed keys", () => {
		const [c] = conflicts(map, 'note.lock', 'ArrowDown');
		expect(c.kind).toBe('fixed');
		expect(c.other).toBe('note.next');
	});

	it("keeps the theme editor's undo keys from the shell's commands", () => {
		const [c] = conflicts(map, 'go.trash', 'Mod+y');
		expect(c).toMatchObject({ kind: 'fixed', other: 'theme.redo' });
		expect(c.message).toBe(
			"Ctrl+Y is always Redo in the theme editor, so “Go to the trash” would not work there; that can't change."
		);
		expect(conflicts(map, 'palette', 'Mod+Shift+z')[0]).toMatchObject({ other: 'theme.redo' });
		expect(conflicts(map, 'search', 'Mod+z')[0]).toMatchObject({ other: 'theme.undo' });
		// The app's own undo is what the editor's stands in for.
		const undo = new Map(map);
		undo.set('undo', []);
		expect(conflicts(undo, 'undo', 'Mod+z')).toEqual([]);
		// A focused note is not heard while the editor is open.
		expect(kinds('note.lock', 'Mod+y')).toEqual([]);
	});

	it('asks for a modifier where the command works while typing', () => {
		expect(kinds('palette', 'p')).toEqual(['field']);
		expect(kinds('palette', 'Mod+Alt+p')).toEqual([]);
		expect(kinds('palette', 'F8')).toEqual([]);
	});

	it('finds the same key in the same scope', () => {
		const [c] = conflicts(map, 'note.new', 'x');
		expect(c).toMatchObject({ kind: 'same-scope', other: 'note.lock' });
		expect(c.message).toBe('X already does “Lock or unlock” on a note in the list.');
	});

	it('finds the same key in an overlapping scope', () => {
		const [c] = conflicts(map, 'note.lock', 'n');
		expect(c).toMatchObject({ kind: 'overlap', other: 'note.quick' });
		expect(c.message).toBe(
			'On a note in the list, N would do “Lock or unlock” instead of “Quick note”.'
		);
	});

	it('finds a key that starts a sequence, and a sequence a key starts', () => {
		const [c] = conflicts(map, 'go.trash', 'g');
		expect(c.kind).toBe('prefix');
		expect(c.message).toBe('G starts “Go to the subnotebooks” (G then S) and 4 more.');
		expect(kinds('go.trash', 'n t')).toEqual(['prefix']);
		expect(kinds('go.archive', 'g x')).toEqual([]);
	});
});

describe('swapConflicts', () => {
	const after = (
		id: Parameters<typeof conflicts>[1],
		old: string,
		other: Parameters<typeof conflicts>[1],
		key: string
	) => swapConflicts(map, { id, old }, { id: other, key }).map((c) => c.kind);

	it('allows a swap the other command can take', () => {
		expect(after('note.lock', 'x', 'note.new', 'a')).toEqual([]);
	});

	it('never hands the palette a plain key', () => {
		// Quick note's N for the palette's Ctrl+K: every N typed would open it.
		expect(after('note.quick', 'n', 'palette', 'Mod+k')).toContain('field');
	});

	it('never hands a focused scope a sequence', () => {
		// Go to the subnotebooks's G S for Lock's X: G S never fires on a note.
		expect(after('go.notebook', 'g s', 'note.lock', 'x')).toContain('sequence');
	});

	it('never hands a command a reserved key', () => {
		// A note's Alt+Left for Quick note's N: the browser goes back.
		expect(after('note.move-out', 'Alt+ArrowLeft', 'note.quick', 'n')).toContain('reserved');
	});
});

describe('swap', () => {
	it('moves rather than swaps when asked to', () => {
		const out = swap({}, { id: 'note.quick', old: 'n' }, { id: 'palette', key: 'Mod+k' }, false);
		expect(out).toEqual({ palette: [], 'note.quick': ['Mod+k'] });
	});

	it('gives the other command the key being replaced', () => {
		const out = swap({}, { id: 'note.lock', old: 'x' }, { id: 'note.new', key: 'a' });
		expect(out).toEqual({ 'note.lock': ['a'], 'note.new': ['x'] });
	});

	it('moves a key that is being added', () => {
		const out = swap({}, { id: 'note.lock' }, { id: 'note.new', key: 'a' });
		expect(out).toEqual({ 'note.lock': ['x', 'a'], 'note.new': [] });
	});

	it('drops entries that end up as the defaults', () => {
		const once = swap({}, { id: 'note.lock', old: 'x' }, { id: 'note.new', key: 'a' });
		expect(swap(once, { id: 'note.lock', old: 'a' }, { id: 'note.new', key: 'x' })).toEqual({});
	});
});
