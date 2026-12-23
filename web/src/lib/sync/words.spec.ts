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

it('a word is a person’s, a project’s or the library’s, and comes off again', async () => {
	await setWord(ws, 'mine', 'house', ' Brightwell ', true);
	expect(row('ada', 'Brightwell')).toMatchObject({
		word: 'Brightwell',
		user_id: 'ada',
		project_id: null,
		deleted_at: null
	});
	await setWord(ws, 'project', 'house', 'Whirlo', true);
	expect(row('house', 'Whirlo')).toMatchObject({ user_id: null, project_id: 'house' });
	await setWord(ws, 'library', 'house', 'Preston', true);
	expect(row(null, 'Preston')).toMatchObject({ user_id: null, project_id: null });
	await setWord(ws, 'project', 'house', 'Whirlo', false);
	expect(row('house', 'Whirlo')?.deleted_at).toBeTruthy();
	await setWord(ws, 'project', 'house', 'Whirlo', true);
	expect(row('house', 'Whirlo')?.deleted_at).toBeNull();
});

it('an unfiled page has no project’s list to put one in, and nothing is made to take off a word not there', async () => {
	await setWord(ws, 'project', null, 'Whirlo', true);
	await setWord(ws, 'mine', null, 'Whirlo', false);
	await setWord(ws, 'mine', null, '  ', true);
	expect(engine.replica(ws)!.rows.size).toBe(0);
});
