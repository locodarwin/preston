// Lists that two people change while apart: an edit says what the list was, and an undo
// takes back what its own step did to it. The server does the rest (lists.go).
import { expect, it, vi } from 'vitest';
import { engine } from './engine.svelte';

function notebook() {
	const ws = `lists-${Math.random()}`;
	const replica = engine.sample(ws, []);
	const made = vi.spyOn(replica, 'prepare');
	/** The last edit made, as it is sent. */
	const last = () => {
		const { value } = made.mock.results.at(-1)!;
		return { fields: value.op.fields, was: value.op.was };
	};
	return { ws, replica, last };
}

it('an edit of a list says what the list was, and no other edit does', async () => {
	const { ws, last } = notebook();
	await engine.mutate(ws, 'note', 'n', { title: 'Rose', aliases: ['A'] });
	expect(last().was).toBeUndefined();
	await engine.mutate(ws, 'note', 'n', { aliases: ['A', 'B'] });
	expect(last().was).toEqual({ aliases: ['A'] });
	await engine.mutate(ws, 'note', 'n', { title: 'Roses' });
	expect(last().was).toBeUndefined();
	await engine.mutate(ws, 'note_template', 't', { name: 'Plant' });
	const field = { id: 'f', name: 'Soil', kind: 'short_text' };
	await engine.mutate(ws, 'note_template', 't', { fields: [field] });
	expect(last().was).toEqual({ fields: [] });
});

it('an undo takes out what its step put in, and not what others did since', async () => {
	const { ws, replica, last } = notebook();
	await engine.mutate(ws, 'note', 'n', { title: 'Rose', aliases: ['A'] });
	await engine.mutate(ws, 'note', 'n', { aliases: ['A', 'mine'] });
	const theirs = { aliases: ['A', 'mine', 'theirs'] };
	replica.remote('note', 'n', theirs, { aliases: `${Date.now() + 1000}-0000-z` });
	await engine.undo();
	expect(last()).toEqual({ fields: { aliases: ['A'] }, was: { aliases: ['A', 'mine'] } });
});
