// Lists and words that two people change while apart: an edit says what the field was, and an
// undo takes back what its own step did to it. The server does the rest (lists.go, words.go).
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

it('an edit of a list or of words says what was there, and no other edit does', async () => {
	const { ws, last } = notebook();
	await engine.mutate(ws, 'note', 'n', { title: 'Rose', aliases: ['A'] });
	expect(last().was).toBeUndefined();
	await engine.mutate(ws, 'note', 'n', { aliases: ['A', 'B'] });
	expect(last().was).toEqual({ aliases: ['A'] });
	await engine.mutate(ws, 'note', 'n', { title: 'Roses' });
	expect(last().was).toEqual({ title: 'Rose' });
	await engine.mutate(ws, 'note', 'n', { sort_key: 'a5' });
	expect(last().was).toBeUndefined();
	await engine.mutate(ws, 'subnotebook', 's', { name: 'Harbor' });
	await engine.mutate(ws, 'subnotebook', 's', { description: 'Dawn', color: 'red' });
	expect(last().was).toEqual({ description: '' });
	for (const kind of ['short_text', 'long_text', 'number', 'date', 'choice', 'link']) {
		await engine.mutate(ws, 'note_field', kind, { note_id: 'n', name: 'X', kind, value: '1' });
		await engine.mutate(ws, 'note_field', kind, { value: '2' });
		expect(last().was, kind).toEqual(kind.endsWith('_text') ? { value: '1' } : undefined);
	}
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

it('an undo of words is a change from what its step left', async () => {
	const { ws, replica, last } = notebook();
	await engine.mutate(ws, 'subnotebook', 's', { name: 'Harbor', description: 'Dawn.' });
	const type = (description: string) =>
		engine.mutate(ws, 'subnotebook', 's', { description }, { typing: true });
	await type('Dawn. The');
	await type('Dawn. The boat.');
	const theirs = { description: 'At Dawn. The boat.' };
	replica.remote('subnotebook', 's', theirs, { description: `${Date.now() + 5000}-0000-z` });
	await engine.undo();
	expect(last()).toEqual({
		fields: { description: 'Dawn.' },
		was: { description: 'Dawn. The boat.' }
	});
});
