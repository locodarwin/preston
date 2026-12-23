import { afterEach, beforeEach, expect, it } from 'vitest';
import { engine } from './engine.svelte';
import { wordId } from './workedids';
import { setWord } from './words';

let ws = '';
beforeEach(() => {
	ws = `words-${Math.random()}`;
	engine.user = 'ada';
	engine.sample(ws, []);
});
afterEach(() => {
	engine.dropSample(ws);
	engine.user = null;
});
const row = (owner: string | null, word: string) =>
	engine.replica(ws)!.get('dictionary_word', wordId(ws, owner, word))?.values;

it('a word is a person’s, a subnotebook’s or the notebook’s, and comes off again', async () => {
	await setWord(ws, 'mine', 'house', ' Brightwell ', true);
	expect(row('ada', 'Brightwell')).toMatchObject({
		word: 'Brightwell',
		user_id: 'ada',
		subnotebook_id: null,
		deleted_at: null
	});
	await setWord(ws, 'subnotebook', 'house', 'Whirlo', true);
	expect(row('house', 'Whirlo')).toMatchObject({ user_id: null, subnotebook_id: 'house' });
	await setWord(ws, 'notebook', 'house', 'Preston', true);
	expect(row(null, 'Preston')).toMatchObject({ user_id: null, subnotebook_id: null });
	await setWord(ws, 'subnotebook', 'house', 'Whirlo', false);
	expect(row('house', 'Whirlo')?.deleted_at).toBeTruthy();
	await setWord(ws, 'subnotebook', 'house', 'Whirlo', true);
	expect(row('house', 'Whirlo')?.deleted_at).toBeNull();
});

it('an unfiled note has no subnotebook’s list to put one in, and nothing is made to take off a word not there', async () => {
	await setWord(ws, 'subnotebook', null, 'Whirlo', true);
	await setWord(ws, 'mine', null, 'Whirlo', false);
	await setWord(ws, 'mine', null, '  ', true);
	expect(engine.replica(ws)!.rows.size).toBe(0);
});
