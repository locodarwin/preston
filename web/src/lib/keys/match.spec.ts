import { beforeEach, describe, expect, it } from 'vitest';
import { effective } from './bindings';
import type { KeyLike } from './chord';
import type { Scope } from './commands';
import { buildIndex, Matcher, SEQUENCE_MS, type Index } from './match';

function press(key: string, rest: Partial<KeyLike> = {}): KeyLike {
	const code = /^[a-z]$/i.test(key)
		? `Key${key.toUpperCase()}`
		: /^[0-9]$/.test(key)
			? `Digit${key}`
			: key;
	return { key, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...rest };
}

let now = 0;
let matcher: Matcher;
let index: Index;
const defaults = (singleKeys = true) => buildIndex(effective({}), singleKeys);
const match = (scope: Scope, e: KeyLike, ctx?: { field?: boolean; handled?: boolean }) =>
	matcher.match(index, scope, e, ctx);

beforeEach(() => {
	now = 1000;
	matcher = new Matcher(() => now);
	index = defaults();
});

describe('the default keys', () => {
	it.each([
		['anywhere', press('n'), 'project.new'],
		['anywhere', press('N', { shiftKey: true }), 'project.new'],
		['anywhere', press('N'), 'project.new'],
		['anywhere', press('k', { ctrlKey: true }), 'palette'],
		['anywhere', press('k', { metaKey: true }), 'palette'],
		['anywhere', press('/'), 'search'],
		['anywhere', press('?', { code: 'Slash', shiftKey: true }), 'help'],
		['anywhere', press('/', { code: 'Slash', ctrlKey: true }), 'help'],
		['anywhere', press('z', { ctrlKey: true }), 'undo'],
		['anywhere', press('Z', { ctrlKey: true, shiftKey: true }), null],
		['anywhere', press('k', { ctrlKey: true, shiftKey: true }), null],
		['anywhere', press('x'), null],
		['section', press('j'), 'section.next'],
		['section', press('ArrowDown'), 'section.next'],
		['section', press('k'), 'section.prev'],
		['section', press('ArrowUp'), 'section.prev'],
		['section', press('ArrowLeft'), 'section.fold'],
		['section', press('Enter'), 'section.open'],
		['section', press('a'), 'section.new'],
		['section', press('F2'), 'section.rename'],
		['section', press('x'), 'section.include'],
		['section', press('X', { shiftKey: true }), 'section.include'],
		['section', press('ArrowUp', { altKey: true }), 'section.move-up'],
		['section', press('ArrowDown', { altKey: true }), 'section.move-down'],
		['section', press('ArrowRight', { altKey: true }), 'section.move-in'],
		['section', press('ArrowLeft', { altKey: true }), 'section.move-out'],
		['section', press('ArrowUp', { altKey: true, shiftKey: true }), 'section.move-up'],
		['section', press('j', { altKey: true }), null],
		['section', press('j', { ctrlKey: true }), null],
		['section', press('Delete'), 'section.delete'],
		['section', press('Backspace'), 'section.delete'],
		['section', press('Delete', { shiftKey: true }), 'section.delete'],
		['section', press('n'), null]
	] as const)('%s: %o gives %s', (scope, e, want) => {
		expect(match(scope, e)).toBe(want);
	});

	it('goes with G then a letter within the window, and not after it', () => {
		expect(match('anywhere', press('g'))).toBeNull();
		now += 500;
		expect(match('anywhere', press('l'))).toBe('go.library');
		expect(match('anywhere', press('g'))).toBeNull();
		now += SEQUENCE_MS + 100;
		expect(match('anywhere', press('l'))).toBeNull();
		for (const [k, id] of [
			['a', 'go.archive'],
			['t', 'go.trash'],
			['h', 'go.help'],
			['L', 'go.library']
		]) {
			match('anywhere', press('g'));
			expect(match('anywhere', press(k))).toBe(id);
		}
	});

	it('takes G then N as a new project', () => {
		match('anywhere', press('g'));
		expect(match('anywhere', press('n'))).toBe('project.new');
	});

	it('lets only the palette through in a field, and nothing a row took', () => {
		expect(match('anywhere', press('n'), { field: true })).toBeNull();
		expect(match('anywhere', press('k', { ctrlKey: true }), { field: true })).toBe('palette');
		expect(match('anywhere', press('z', { ctrlKey: true }), { field: true })).toBeNull();
		expect(match('anywhere', press('n'), { handled: true })).toBeNull();
		expect(match('anywhere', press('k', { ctrlKey: true }), { handled: true })).toBe('palette');
	});

	it('keeps the first key of a sequence while typing, and drops it once a row takes a key', () => {
		match('anywhere', press('g'));
		match('anywhere', press('a'), { field: true });
		expect(match('anywhere', press('l'))).toBe('go.library');
		match('anywhere', press('g'));
		match('anywhere', press('x'), { handled: true });
		expect(match('anywhere', press('l'))).toBeNull();
	});

	it('leaves the second key of a sequence to the window on a row', () => {
		match('anywhere', press('g'));
		expect(match('section', press('l'))).toBeNull();
		expect(match('anywhere', press('l'))).toBe('go.library');
		// Not part of a sequence: the row's.
		match('anywhere', press('g'));
		expect(match('section', press('x'))).toBe('section.include');
	});
});

describe('single-key shortcuts off', () => {
	beforeEach(() => {
		index = defaults(false);
	});

	it('turns off character keys anywhere', () => {
		expect(match('anywhere', press('n'))).toBeNull();
		expect(match('anywhere', press('/'))).toBeNull();
		match('anywhere', press('g'));
		expect(match('anywhere', press('l'))).toBeNull();
	});

	it('leaves the shortcut list on Ctrl or Cmd and /, outside fields', () => {
		index = defaults(false);
		expect(match('anywhere', press('?', { code: 'Slash', shiftKey: true }))).toBeNull();
		expect(match('anywhere', press('/', { code: 'Slash', ctrlKey: true }))).toBe('help');
		expect(match('anywhere', press('/', { code: 'Slash', metaKey: true }))).toBe('help');
		expect(match('anywhere', press('/', { code: 'Slash', ctrlKey: true }), { field: true })).toBe(
			null
		);
	});

	it('leaves keys with a modifier, named keys and focused keys working', () => {
		expect(match('section', press('x'))).toBe('section.include');
		expect(match('anywhere', press('k', { ctrlKey: true }))).toBe('palette');
		index = buildIndex(effective({ 'project.new': ['F2'], 'go.library': ['Alt+l'] }), false);
		expect(match('anywhere', press('F2'))).toBe('project.new');
		expect(match('anywhere', press('l', { altKey: true }))).toBe('go.library');
	});
});

describe('held keys', () => {
	it('keep a sequence waiting while its first key is held', () => {
		match('anywhere', press('g'));
		now += 900;
		expect(match('anywhere', press('g', { repeat: true }))).toBeNull();
		now += 900;
		expect(match('anywhere', press('g', { repeat: true }))).toBeNull();
		now += 300;
		expect(match('anywhere', press('l'))).toBe('go.library');
	});

	it('repeat moves only', () => {
		expect(match('section', press('x', { repeat: true }))).toBeNull();
		expect(match('section', press('Delete', { repeat: true }))).toBeNull();
		expect(match('section', press('a', { repeat: true }))).toBeNull();
		expect(match('section', press('j', { repeat: true }))).toBe('section.next');
		expect(match('section', press('ArrowUp', { altKey: true, repeat: true }))).toBe(
			'section.move-up'
		);
		expect(match('anywhere', press('n', { repeat: true }))).toBeNull();
	});
});

describe('changed keys', () => {
	it('match what the person chose', () => {
		index = buildIndex(effective({ 'project.new': ['q'], 'go.library': ['g q'] }), true);
		expect(match('anywhere', press('n'))).toBeNull();
		expect(match('anywhere', press('q'))).toBe('project.new');
		match('anywhere', press('g'));
		expect(match('anywhere', press('q'))).toBe('go.library');
	});

	it('let Shift and a sequence start be a key of its own', () => {
		index = buildIndex(effective({ 'go.trash': ['Shift+g'] }), true);
		expect(match('anywhere', press('G', { shiftKey: true }))).toBe('go.trash');
		// Plain G still starts the sequences.
		expect(match('anywhere', press('g'))).toBeNull();
		expect(match('anywhere', press('l'))).toBe('go.library');
	});

	it('never match a plain key for the palette, whatever the map holds', () => {
		const map = effective({});
		map.set('palette', ['n']);
		index = buildIndex(map, true);
		expect(match('anywhere', press('n'), { field: true })).toBeNull();
	});

	it('let the narrower scope win on a row', () => {
		index = buildIndex(effective({ 'section.include': ['n'] }), true);
		expect(match('section', press('n'))).toBe('section.include');
		expect(match('anywhere', press('n'))).toBe('project.new');
	});
});

describe("a wiki page's comment key", () => {
	// It was once left out of the keys matched at all, so it never worked.
	it('is heard, with either of its keys', () => {
		expect(match('elsewhere', press('M', { ctrlKey: true, shiftKey: true }), { field: true })).toBe(
			'doc.comment'
		);
		expect(match('elsewhere', press('m', { ctrlKey: true, altKey: true }), { field: true })).toBe(
			'doc.comment'
		);
		expect(match('elsewhere', press('m', { metaKey: true, altKey: true }))).toBe('doc.comment');
	});

	it('follows a change of key, and the keys no widget may change stay out', () => {
		index = buildIndex(effective({ 'doc.comment': ['Alt+Shift+c'] }), true);
		expect(match('elsewhere', press('C', { altKey: true, shiftKey: true }))).toBe('doc.comment');
		expect(match('elsewhere', press('M', { ctrlKey: true, shiftKey: true }))).toBeNull();
		expect(match('elsewhere', press('b', { ctrlKey: true }))).toBeNull();
	});

	it('is not Ctrl and Alt where they type a character (AltGr)', () => {
		const altGr = press('m', {
			ctrlKey: true,
			altKey: true,
			getModifierState: (k: string) => k === 'AltGraph'
		});
		expect(match('elsewhere', altGr, { field: true })).toBeNull();
		const shifted = press('M', { ctrlKey: true, shiftKey: true });
		expect(match('elsewhere', shifted, { field: true })).toBe('doc.comment');
	});
});
