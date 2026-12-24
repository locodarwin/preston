import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { untilIn } from '../../docs/arriving.svelte';
import { createSubnotebook } from '../../sync/data';
import { isUnmade, makeNote, saysNothing } from '../../sync/blankNotes';
import { LiveDoc } from '../../sync/docs';
import { engine } from '../../sync/engine.svelte';
import { FRAGMENT } from '../../sync/liveBody';
import { createNote, moveNotes, setNoteLock } from '../../sync/notes';
import { saveTyping } from '../../sync/openTexts';
import { QuickSession } from './quickSession.svelte';
import { setQuickTag } from './quickTags';

let ws = '';
let house = '';
let quick: QuickSession;
const lib = () => engine.replica(ws)!;
/** The note's text as its rows have it. */
const said = () => {
	const doc = new LiveDoc(ws, quick.id, async () => {});
	doc.sync(lib().noteUpdates(quick.id));
	const lines = doc.fragment.toArray().map((p) => (p as Y.XmlElement).get(0)?.toString() ?? '');
	void doc.close();
	return lines.join('\n');
};
/** Types a line in a document as the editor does. */
const write = (doc: LiveDoc, text: string, node = 'paragraph') => {
	const p = new Y.XmlElement(node);
	if (text) p.push([new Y.XmlText(text)]);
	doc.fragment.push([p]);
};

beforeEach(async () => {
	vi.useFakeTimers();
	ws = `quick-${Math.random()}`;
	engine.user = 'ada';
	engine.sample(ws, []);
	house = await createSubnotebook(ws, { name: 'House' });
	quick = new QuickSession(ws);
});
afterEach(() => {
	quick.end();
	vi.runOnlyPendingTimers();
	vi.useRealTimers();
	engine.dropSample(ws);
	engine.user = null;
});

describe('a quick note', () => {
	it('is made at the first letter, with it, and goes on being saved', () => {
		quick.typed(' ');
		quick.typed('\n');
		expect(quick.note).toBeUndefined();
		quick.typed('T');
		expect(quick.note).toMatchObject({ subnotebookId: null, unfiledBy: 'ada', title: '' });
		expect(said()).toBe('T');
		quick.typed('Tide');
		expect(said()).toBe('T');
		vi.advanceTimersByTime(500);
		expect(said()).toBe('Tide');
		// What saves everything, as before signing out, saves the rest at once.
		quick.typed('Tide times\nLow at six.');
		saveTyping();
		expect(said()).toBe('Tide times\nLow at six.');
	});

	it('is made by its title alone, once that says something', () => {
		quick.titled('  ');
		expect(quick.note).toBeUndefined();
		quick.titled(' T');
		expect(quick.note?.title).toBe('T');
		quick.titled(' Tides ');
		vi.advanceTimersByTime(500);
		expect(quick.note?.title).toBe('Tides');
	});

	it('is made where it was chosen to be, and is moved after that', async () => {
		expect(quick.place).toBeNull();
		expect(quick.choose(house)).toBe(true);
		expect(quick.place).toBe(house);
		quick.typed('Paint');
		expect(quick.note).toMatchObject({ subnotebookId: house, unfiledBy: null });
		expect(quick.choose(null)).toBe(false);
		await moveNotes(ws, [quick.id], { subnotebookId: null });
		expect(quick.place).toBeNull();
	});

	it('cannot be undone away by the app’s undo', async () => {
		quick.typed('Kept');
		await engine.undo();
		expect(quick.note).toBeDefined();
	});

	it('is made by the editor once its text says something, and not before', async () => {
		const doc = new LiveDoc(ws, quick.id);
		write(doc, '');
		write(doc, ' ');
		write(doc, '', 'heading');
		await doc.flush();
		expect(quick.note).toBeUndefined();
		expect(lib().rows.size).toBe(1);
		write(doc, '', 'horizontalRule');
		await doc.flush();
		expect(quick.note).toBeDefined();
		// All that was there before it is in it.
		expect(doc.fragment.length).toBe(4);
		const again = new LiveDoc(ws, quick.id, async () => {});
		again.sync(lib().noteUpdates(quick.id));
		expect(again.fragment.length).toBe(4);
		await Promise.all([doc.close(), again.close()]);
	});

	it('leaves nothing when its editor closes with nothing in it', async () => {
		const doc = new LiveDoc(ws, quick.id);
		write(doc, '  ');
		quick.save();
		quick.letGoIfBlank(saysNothing(doc.ydoc));
		quick.end();
		await doc.close();
		vi.runAllTimers();
		expect(lib().rows.size).toBe(1);
		expect(isUnmade(quick.id)).toBe(false);
	});

	it('is made for a picture on its way', () => {
		makeNote(quick.id);
		expect(quick.note).toBeDefined();
	});
});

describe('its tags', () => {
	it('do not make it, and are on it once it is', async () => {
		setQuickTag(quick, 'plan', true);
		setQuickTag(quick, 'house', true);
		setQuickTag(quick, 'PLAN', false);
		quick.save();
		expect(quick.note).toBeUndefined();
		expect(lib().rows.size).toBe(1);
		expect(quick.tags).toEqual(['house']);
		quick.typed('T');
		expect(quick.note?.tags).toEqual(['house']);
		expect(setQuickTag(quick, 'roof', true).changed).toBe(1);
		expect(quick.note?.tags).toEqual(['house', 'roof']);
		expect(quick.tags).toEqual(['house', 'roof']);
		await engine.undo();
		expect(quick.note?.tags).toEqual(['house', 'roof']);
		await moveNotes(ws, [quick.id], { subnotebookId: house });
		expect(quick.note).toMatchObject({ subnotebookId: house, tags: ['house', 'roof'] });
	});

	it('keep nothing that has no words, and are there when it is written in once more', () => {
		setQuickTag(quick, 'house', true);
		quick.typed('T');
		quick.typed('');
		quick.save();
		quick.letGoIfBlank(null);
		expect(quick.note).toBeUndefined();
		expect(quick.tags).toEqual(['house']);
		setQuickTag(quick, 'plan', true);
		expect(quick.note).toBeUndefined();
		quick.typed('Tide');
		expect(quick.note?.tags).toEqual(['house', 'plan']);
	});

	it('go with it when it is opened in full with nothing else in it', () => {
		setQuickTag(quick, 'house', true);
		quick.make();
		expect(quick.note?.tags).toEqual(['house']);
	});

	it('stay as they are while it is locked', async () => {
		quick.typed('T');
		await setNoteLock(ws, quick.id, true);
		expect(setQuickTag(quick, 'house', true)).toMatchObject({ changed: 0, kept: 1 });
		expect(quick.tags).toEqual([]);
	});
});

describe('emptied again', () => {
	it('goes, and comes back when it is written in once more', () => {
		quick.typed('T');
		quick.typed('');
		quick.save();
		quick.letGoIfBlank(null);
		expect(quick.note).toBeUndefined();
		expect(lib().note(quick.id)?.deletedAt).toBeTruthy();
		expect(quick.lost).toBe(false);
		quick.typed('Tide');
		expect(quick.note).toBeDefined();
		expect(said()).toBe('Tide');
	});

	it('stays gone, whatever the plain field said before the editor took its place', () => {
		quick.typed('x');
		quick.save();
		expect(quick.left()).toBeNull();
		quick.letGoIfBlank(true);
		expect(quick.note).toBeUndefined();
		// As everything open is saved when the page goes.
		saveTyping(true);
		expect(quick.note).toBeUndefined();
	});

	it('goes with a title taken out again', () => {
		quick.titled('T');
		quick.titled('');
		quick.save();
		quick.letGoIfBlank(null);
		expect(quick.note).toBeUndefined();
	});

	it('stays with anything in it', async () => {
		const stays = (blank: boolean | null = null) => {
			quick.letGoIfBlank(blank);
			expect(quick.note).toBeDefined();
		};
		quick.typed('T');
		stays();
		quick.typed('');
		quick.titled('Tides');
		quick.save();
		stays();
		quick.titled('');
		quick.save();
		// Someone else's words, which only this device's rows know of yet.
		const other = new LiveDoc(ws, quick.id);
		other.sync(lib().noteUpdates(quick.id));
		write(other, 'From the laptop');
		await other.close();
		stays();
		stays(false);

		// A picture that is still coming, and one that is there.
		let arrived = () => {};
		const coming = untilIn(quick.id, () => new Promise<void>((done) => (arrived = done)));
		stays(true);
		arrived();
		await coming;
		await engine.mutate(ws, 'note_attachment', 'boat', {
			note_id: quick.id,
			filename: 'boat.png',
			mime: 'image/png',
			size: 1,
			uploaded_by: 'ada'
		});
		stays(true);
		await engine.mutate(ws, 'note_attachment', 'boat', { deleted_at: new Date().toISOString() });

		// A note under it, one in the trash too.
		const under = await createNote(ws, { subnotebookId: null, parentId: quick.id });
		stays(true);
		await engine.mutate(ws, 'note', under, { parent_id: null });
		await setNoteLock(ws, quick.id, true);
		stays(true);
		await setNoteLock(ws, quick.id, false);
		quick.letGoIfBlank(true);
		expect(quick.note).toBeUndefined();
	});
});

it('says when someone else has taken the note away', async () => {
	expect(quick.lost).toBe(false);
	quick.typed('T');
	expect(quick.lost).toBe(false);
	await engine.mutate(ws, 'note', quick.id, { deleted_at: new Date().toISOString() });
	expect(quick.lost).toBe(true);
});

it('finds nothing in a text only when there is nothing', () => {
	const blank = (...nodes: [string, string?][]) => {
		const y = new Y.Doc();
		for (const [name, text] of nodes) {
			const el = new Y.XmlElement(name);
			if (text !== undefined) el.push([new Y.XmlText(text)]);
			y.getXmlFragment(FRAGMENT).push([el]);
		}
		return saysNothing(y);
	};
	expect(blank()).toBe(true);
	expect(blank(['paragraph'], ['paragraph', ' \u00a0'], ['heading', ''], ['bulletList'])).toBe(
		true
	);
	expect(blank(['paragraph', '.'])).toBe(false);
	for (const thing of ['image', 'table', 'horizontalRule', 'drawingEmbed', 'codeBlock', 'fold'])
		expect(blank(['paragraph'], [thing]), thing).toBe(false);
	const y = new Y.Doc();
	const p = new Y.XmlElement('paragraph');
	p.push([new Y.XmlElement('image')]);
	y.getXmlFragment(FRAGMENT).push([p]);
	expect(saysNothing(y)).toBe(false);
});
