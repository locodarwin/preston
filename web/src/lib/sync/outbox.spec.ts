import { describe, expect, it } from 'vitest';
import type { Pending } from './db';
import { SYNC_SCHEMA } from './entities';
import {
	FIRST_SCHEMA,
	goesFor,
	onePush,
	PUSH_BYTES,
	upgrade,
	UPGRADES,
	wholeWords
} from './outbox';
import type { Op } from './replica.svelte';

const op: Op = {
	opId: 'op1',
	entity: 'note',
	id: 'p1',
	hlc: '0000000001000-0000-me',
	fields: { title: 'Old shape' }
};

// A pretend version 2 that renamed a note's title to name.
const steps = {
	1: (o: Op): Op => {
		const { title, ...rest } = o.fields;
		return { ...o, fields: { ...rest, name: title } };
	}
};

describe('outbox upgrades', () => {
	it('has a step from every older version to SYNC_SCHEMA', () => {
		for (let v = FIRST_SCHEMA; v < SYNC_SCHEMA; v++)
			expect(UPGRADES[v], `from ${v}`).toBeTypeOf('function');
		expect(upgrade({ ws: 'w', op, schema: FIRST_SCHEMA })).not.toBeNull();
	});

	it('rewrites an edit made under an older version instead of sending it as it was', () => {
		const sent = upgrade({ ws: 'w', op, schema: 1 }, 2, steps);
		expect(sent).not.toEqual(op);
		expect(sent?.fields).toEqual({ name: 'Old shape' });
		expect(sent?.opId).toBe('op1');
	});

	it('treats an edit saved before versions were kept as the first version', () => {
		const old: Pending = { ws: 'w', op };
		expect(upgrade(old, 2, steps)?.fields).toEqual({ name: 'Old shape' });
	});

	it('sends an edit of the current version unchanged', () => {
		expect(upgrade({ ws: 'w', op, schema: 2 }, 2, steps)).toBe(op);
	});

	it('will not send an edit made by a newer app', () => {
		expect(upgrade({ ws: 'w', op, schema: 3 }, 2, steps)).toBeNull();
	});

	it('refuses an edit it has no step for', () => {
		expect(() => upgrade({ ws: 'w', op, schema: 1 }, 2, {})).toThrow(/schema 1/);
	});
});

describe('one push', () => {
	const edit = (ws: string, chars: number, char = 'x'): Pending => ({
		ws,
		op: { ...op, fields: { body: char.repeat(chars) } }
	});

	it('holds as many edits as fit, and one at least', () => {
		const small = [edit('w', 10), edit('w', 10), edit('w', 10)];
		expect(onePush(small)).toEqual(small);
		const half = edit('w', PUSH_BYTES / 2 - 1000);
		expect(onePush([half, half, half])).toHaveLength(2);
		expect(onePush([edit('w', PUSH_BYTES * 2), half])).toHaveLength(1);
		expect(onePush([])).toEqual([]);
	});

	it('counts bytes as they are sent, not characters', () => {
		// Three bytes each in UTF-8.
		const third = edit('w', PUSH_BYTES / 6, '\u3042');
		expect(onePush([third, third, third])).toHaveLength(1);
	});

	it('holds one notebook alone', () => {
		expect(onePush([edit('a', 1), edit('a', 1), edit('b', 1), edit('a', 1)])).toHaveLength(2);
	});
});

describe('edits that say what they are a change to', () => {
	const typed = (title: string, was?: string): Op => ({
		...op,
		fields: { title },
		...(was === undefined ? {} : { was: { title: was } })
	});

	it('take the place of the one they build on and of no other', () => {
		expect(goesFor(typed('a b', 'a'), typed('a', ''))).toBe(true);
		expect(goesFor(typed('a b', 'theirs'), typed('a', ''))).toBe(false);
		expect(goesFor(typed('a b'), typed('a'))).toBe(true);
	});

	it('are the whole words for a server from a backup, and lists stay changes', () => {
		expect(wholeWords(typed('a b', 'a'))).toEqual(typed('a b'));
		const note: Op = {
			...op,
			entity: 'note',
			fields: { title: 'Rose', aliases: ['A'] },
			was: { title: 'R', aliases: [] }
		};
		expect(wholeWords(note).was).toEqual({ aliases: [] });
	});
});
