import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assign, changed, clash, effective, reset } from './bindings';
import { COMMANDS, isCommand, type CommandId, type Scope } from './commands';

describe('effective', () => {
	it('gives the defaults when nothing changed', () => {
		const map = effective({});
		for (const c of COMMANDS) expect(map.get(c.id), c.id).toEqual('remappable' in c ? [] : c.keys);
		expect([...map.keys()]).toEqual(COMMANDS.map((c) => c.id));
	});

	it('lays the changes over the defaults', () => {
		const map = effective({ 'project.new': ['q'], 'section.include': [] });
		expect(map.get('project.new')).toEqual(['q']);
		expect(map.get('section.include')).toEqual([]);
		expect(map.get('search')).toEqual(['/']);
	});

	it('passes over unknown ids and bindings that are not bindings', () => {
		const map = effective({ 'from.the-future': ['F9'], 'project.new': ['Ctrl+n', 'q'] });
		expect(map.get('project.new')).toEqual(['q']);
		expect(map.has('from.the-future' as CommandId)).toBe(false);
	});

	it('never lets a default take a key the person chose', () => {
		// The same key in the same scope: the default goes.
		expect(effective({ 'project.new': ['/'] }).get('search')).toEqual([]);
		// A default sequence started by a chosen key goes too.
		expect(effective({ search: ['g'] }).get('go.library')).toEqual([]);
		// And a chosen sequence makes a default single key that starts it go.
		expect(effective({ 'go.trash': ['n t'] }).get('project.new')).toEqual([]);
		// The same key in an overlapping scope stays: the row wins on a row.
		expect(effective({ 'section.include': ['n'] }).get('project.new')).toEqual(['n']);
	});

	it('gives a key two commands were given to the one first in COMMANDS', () => {
		const map = effective({ 'go.trash': ['F8'], 'go.settings': ['F8'] });
		expect(map.get('go.trash')).toEqual(['F8']);
		expect(map.get('go.settings')).toEqual([]);
	});

	it("passes over a command's own fixed keys and keys that cannot work for it", () => {
		expect(effective({ 'section.next': ['j', 'ArrowDown'] }).get('section.next')).toEqual(['j']);
		expect(effective({ palette: ['q', 'Mod+p'] }).get('palette')).toEqual(['Mod+p']);
		expect(effective({ 'section.include': ['g x', 'c'] }).get('section.include')).toEqual(['c']);
	});

	it('leaves help-only commands with their fixed keys alone', () => {
		expect(effective({ 'section.fold': ['q'] }).get('section.fold')).toEqual([]);
	});
});

describe('assign', () => {
	it('drops an entry equal to the defaults', () => {
		expect(assign({ 'project.new': ['q'] }, 'project.new', ['n'])).toEqual({});
	});

	it('sorts ids and keeps the order of keys', () => {
		const out = assign({ undo: ['Mod+Shift+u'] }, 'project.new', ['q', 'Alt+n']);
		expect(Object.keys(out)).toEqual(['project.new', 'undo']);
		expect(out['project.new']).toEqual(['q', 'Alt+n']);
		expect(JSON.stringify(assign(out, 'go.trash', ['F8']))).toBe(
			'{"go.trash":["F8"],"project.new":["q","Alt+n"],"undo":["Mod+Shift+u"]}'
		);
	});

	it('says which commands changed', () => {
		const map = effective({ 'project.new': ['q'] });
		expect(changed(map, 'project.new')).toBe(true);
		expect(changed(map, 'search')).toBe(false);
	});
});

describe('reset', () => {
	it('brings a command back to its defaults', () => {
		expect(reset({ 'project.new': ['q'], undo: ['F8'] }, 'project.new')).toEqual({
			next: { undo: ['F8'] },
			also: []
		});
	});

	it('takes back a default another command holds after a swap, resetting that one too', () => {
		const swapped = { 'section.include': ['a'], 'section.new': ['x'] };
		// Only removing the entry would leave Include with no key at all.
		expect(effective(assign(swapped, 'section.include', ['x'])).get('section.include')).toEqual([]);
		const { next, also } = reset(swapped, 'section.include');
		expect(also).toEqual(['section.new']);
		expect(next).toEqual({});
		expect(effective(next).get('section.include')).toEqual(['x']);
	});

	it('goes on down the line of holders', () => {
		const chain = {
			'section.include': ['a'],
			'section.new': ['j'],
			'section.next': ['x']
		};
		const { next, also } = reset(chain, 'section.include');
		// Include's X is with Next, whose J is with New.
		expect(also).toEqual(['section.next', 'section.new']);
		expect(next).toEqual({});
		// Something else the person changed is left alone.
		expect(reset({ ...chain, undo: ['F8'] }, 'section.include').next).toEqual({ undo: ['F8'] });
	});
});

describe('the defaults', () => {
	it('have unique ids, in the shape the server takes', () => {
		const ids = COMMANDS.map((c) => c.id);
		expect(new Set(ids).size).toBe(ids.length);
		for (const id of ids) expect(id).toMatch(/^[a-z][a-z0-9.-]{0,47}$/);
	});

	it('never clash with each other', () => {
		const all = COMMANDS.flatMap((c) =>
			[...c.keys, ...('fixed' in c ? c.fixed : [])].map((b) => ({
				id: c.id,
				scope: c.scope as Scope,
				b,
				widget: c.scope === 'elsewhere' && 'remappable' in c
			}))
		);
		// Help-only rows elsewhere are each heard by one widget of their own
		// (the cropper, the panel edges, a menu), so they may share keys.
		for (const [i, a] of all.entries())
			for (const b of all.slice(i + 1))
				if (a.id !== b.id && !(a.widget && b.widget))
					expect(clash(a, b), `${a.id} ${a.b} / ${b.id} ${b.b}`).toBeNull();
	});

	it('name a registry command for every palette item that has a key', () => {
		const palette = readFileSync(
			new URL('../components/CommandPalette.svelte', import.meta.url),
			'utf8'
		);
		const named = [...palette.matchAll(/registry\('([^']+)'/g)].map((m) => m[1]);
		expect(named.length).toBeGreaterThan(10);
		for (const id of named) expect(isCommand(id), id).toBe(true);
	});
});
