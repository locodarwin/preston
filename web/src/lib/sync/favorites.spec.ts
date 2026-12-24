import { afterEach, beforeEach, expect, it } from 'vitest';
import { engine } from './engine.svelte';
import { createSubnotebook } from './data';
import { addFavorite, atHand, isFavorite, moveFavorite, removeFavorite } from './favorites';
import { createNote, deleteNote, restoreNote } from './notes';

let ws = '';
beforeEach(() => {
	ws = `favorites-${Math.random()}`;
	engine.user = 'ada';
	engine.sample(ws, []);
});
afterEach(() => {
	engine.dropSample(ws);
	engine.user = null;
});
const names = () => atHand(ws).map((f) => f.name);

it('favorites are notes and subnotebooks, in an order of their own', async () => {
	const garden = await createSubnotebook(ws, { name: 'Garden' });
	const seeds = await createNote(ws, { subnotebookId: garden, title: 'Seeds' });
	const beds = await createNote(ws, { subnotebookId: garden, title: 'Beds' });
	await addFavorite(ws, 'note', seeds);
	await addFavorite(ws, 'subnotebook', garden);
	await addFavorite(ws, 'note', beds);
	expect(names()).toEqual(['Seeds', 'Garden', 'Beds']);

	// One in the trash is passed over, and is there again when it comes back.
	await deleteNote(ws, seeds);
	expect(names()).toEqual(['Garden', 'Beds']);
	await moveFavorite(ws, beds, -1);
	expect(names()).toEqual(['Beds', 'Garden']);
	await restoreNote(ws, seeds);
	expect(names()).toEqual(['Seeds', 'Beds', 'Garden']);

	await removeFavorite(ws, seeds);
	expect(isFavorite(ws, seeds)).toBe(false);
	await addFavorite(ws, 'note', seeds);
	expect(names()).toEqual(['Beds', 'Garden', 'Seeds']);
});
