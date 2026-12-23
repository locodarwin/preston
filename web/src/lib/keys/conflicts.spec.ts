import { describe, expect, it } from 'vitest';
import { effective } from './bindings';
import { conflicts, swap, swapConflicts } from './conflicts';

const map = effective({});
const kinds = (id: Parameters<typeof conflicts>[1], b: string) =>
	conflicts(map, id, b).map((c) => c.kind);

describe('conflicts', () => {
	it('keeps reserved keys for the browser and the system', () => {
		const [c] = conflicts(map, 'project.new', 'Mod+w');
		expect(c.kind).toBe('reserved');
		expect(c.message).toBe("Ctrl+W closes the browser tab; Preston can't use it.");
		expect(kinds('project.new', 'Mod+l')).toEqual(['reserved']);
		expect(kinds('project.new', 'Tab')).toEqual(['reserved']);
		expect(kinds('go.trash', 'g Escape')).toContain('reserved');
	});

	it('reserves Alt and the side arrows anywhere, but not on a section', () => {
		expect(kinds('go.trash', 'Alt+ArrowLeft')[0]).toBe('reserved');
		expect(kinds('section.move-out', 'Alt+ArrowLeft')).toEqual([]);
		expect(kinds('section.move-out', 'Space')).toEqual([]);
		expect(kinds('go.trash', 'Space')).toEqual(['reserved']);
	});

	it("finds a command's own fixed key, which it always has", () => {
		const [c] = conflicts(map, 'section.next', 'ArrowDown');
		expect(c).toMatchObject({ kind: 'fixed', other: 'section.next' });
		expect(c.message).toBe("Down arrow is always one of “Next section”'s keys already.");
	});

	it('refuses a sequence on a focused section', () => {
		expect(kinds('section.include', 'g x')).toEqual(['sequence']);
	});

	it("keeps another command's fixed keys", () => {
		const [c] = conflicts(map, 'section.include', 'ArrowDown');
		expect(c.kind).toBe('fixed');
		expect(c.other).toBe('section.next');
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
		// A focused section is not heard while the editor is open.
		expect(kinds('section.include', 'Mod+y')).toEqual([]);
	});

	it('asks for a modifier where the command works while typing', () => {
		expect(kinds('palette', 'p')).toEqual(['field']);
		expect(kinds('palette', 'Mod+Alt+p')).toEqual([]);
		expect(kinds('palette', 'F8')).toEqual([]);
	});

	it('finds the same key in the same scope', () => {
		const [c] = conflicts(map, 'section.new', 'x');
		expect(c).toMatchObject({ kind: 'same-scope', other: 'section.include' });
		expect(c.message).toBe(
			"X already does “Include in exports, or leave out” on a section in a project's contents."
		);
	});

	it('finds the same key in an overlapping scope', () => {
		const [c] = conflicts(map, 'section.include', 'n');
		expect(c).toMatchObject({ kind: 'overlap', other: 'project.new' });
		expect(c.message).toBe(
			"On a section in a project's contents, N would do “Include in exports, or leave out” instead of “New writing project”."
		);
	});

	it('finds a key that starts a sequence, and a sequence a key starts', () => {
		const [c] = conflicts(map, 'go.trash', 'g');
		expect(c.kind).toBe('prefix');
		expect(c.message).toBe('G starts “Go to the library” (G then L) and 2 more.');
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
		expect(after('section.include', 'x', 'section.new', 'a')).toEqual([]);
	});

	it('never hands the palette a plain key', () => {
		// New writing project's N for the palette's Ctrl+K: every N typed would open it.
		expect(after('project.new', 'n', 'palette', 'Mod+k')).toContain('field');
	});

	it('never hands a focused scope a sequence', () => {
		// Go to the library's G L for Include's X: G L never fires on a section.
		expect(after('go.library', 'g l', 'section.include', 'x')).toContain('sequence');
	});

	it('never hands a command a reserved key', () => {
		// A section's Alt+Left for New writing project's N: the browser goes back.
		expect(after('section.move-out', 'Alt+ArrowLeft', 'project.new', 'n')).toContain('reserved');
	});
});

describe('swap', () => {
	it('moves rather than swaps when asked to', () => {
		const out = swap({}, { id: 'project.new', old: 'n' }, { id: 'palette', key: 'Mod+k' }, false);
		expect(out).toEqual({ palette: [], 'project.new': ['Mod+k'] });
	});

	it('gives the other command the key being replaced', () => {
		const out = swap({}, { id: 'section.include', old: 'x' }, { id: 'section.new', key: 'a' });
		expect(out).toEqual({ 'section.include': ['a'], 'section.new': ['x'] });
	});

	it('moves a key that is being added', () => {
		const out = swap({}, { id: 'section.include' }, { id: 'section.new', key: 'a' });
		expect(out).toEqual({ 'section.include': ['x', 'a'], 'section.new': [] });
	});

	it('drops entries that end up as the defaults', () => {
		const once = swap({}, { id: 'section.include', old: 'x' }, { id: 'section.new', key: 'a' });
		expect(
			swap(once, { id: 'section.include', old: 'a' }, { id: 'section.new', key: 'x' })
		).toEqual({});
	});
});
