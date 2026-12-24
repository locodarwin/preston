import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { linkChoices } from '../docs/mentions';
import { noteHref, noteTitle, UNFILED, whereIs } from '../notes';
import { createSubnotebook, setSubnotebookDeleted } from './data';
import { engine } from './engine.svelte';
import type { Values } from './entities';
import { startOf } from './hlc';
import {
	addFieldToNotes,
	addNoteField,
	archiveNotes,
	cleanNames,
	createNote,
	createTemplate,
	deleteNote,
	deleteNotes,
	moveField,
	moveNote,
	moveNotes,
	pinNotes,
	restoreNote,
	setAliases,
	setFieldValue,
	setNoteLock,
	setNoteTemplate,
	unarchiveNote,
	updateTemplate
} from './notes';
import { noteFieldId } from './workedids';

// A sample notebook keeps edits in memory, so the engine runs without a
// database or a server: what is tested is what a device shows by itself.
let ws = '';
const lib = () => engine.replica(ws)!;
let house = '';
let trip = '';
const titles = (subnotebookId: string | null) =>
	lib()
		.notes(subnotebookId)
		.map((p) => p.title);

beforeEach(async () => {
	ws = `notes-${Math.random()}`;
	engine.user = 'ada';
	engine.sample(ws, []);
	house = await createSubnotebook(ws, { name: 'House' });
	trip = await createSubnotebook(ws, { name: 'Trip' });
});
afterEach(() => {
	engine.dropSample(ws);
	engine.user = null;
});

describe('a note', () => {
	it('is made in a subnotebook, or in the Unfiled of whoever makes it, and one undo takes it back', async () => {
		const filed = await createNote(ws, { subnotebookId: house, title: ' Paint ' });
		expect(lib().note(filed)).toMatchObject({
			title: 'Paint',
			subnotebookId: house,
			unfiledBy: null,
			createdBy: 'ada',
			parentId: null,
			templateId: null
		});
		const loose = await createNote(ws, { subnotebookId: null });
		expect(lib().note(loose)).toMatchObject({ subnotebookId: null, unfiledBy: 'ada', title: '' });
		expect(whereIs(lib(), lib().note(loose)!)).toBe(UNFILED);
		await engine.undo();
		expect(lib().unfiled()).toEqual([]);
		expect(titles(house)).toEqual(['Paint']);
	});

	it('is where the note it is under is, whatever is asked for', async () => {
		const above = await createNote(ws, { subnotebookId: trip, title: 'Rome' });
		const id = await createNote(ws, { subnotebookId: null, parentId: above, title: 'Hotels' });
		expect(lib().note(id)).toMatchObject({ subnotebookId: trip, unfiledBy: null, parentId: above });
	});

	it('goes by its first line while it has no title', async () => {
		const id = await createNote(ws, {
			subnotebookId: null,
			body: '## Ask about *the hose*\n\nSoon.'
		});
		expect(noteTitle(lib().note(id)!)).toBe('Ask about the hose');
	});

	it('has an address that says nothing of where it is, and is found by other names', async () => {
		const id = await createNote(ws, { subnotebookId: house, title: 'Sam Rivera' });
		await setAliases(ws, id, ['the plumber']);
		expect(noteHref({ id })).toBe(`/notes?note=${id}`);
		expect(whereIs(lib(), lib().note(id)!)).toBe('House');
		expect(linkChoices(lib(), 'plum')).toMatchObject([
			{ id, title: 'Sam Rivera', href: `/notes?note=${id}` }
		]);
		expect(linkChoices(lib(), 'plum', id)).toEqual([]);
	});

	it('takes names the server will: one line, each once, none empty', () => {
		expect(cleanNames([' Sam ', 'Sam', '', 'the\nplumber', 'x'.repeat(300)])).toEqual([
			'Sam',
			'the plumber',
			'x'.repeat(200)
		]);
	});
});

describe('moving', () => {
	it('takes a note and all that is under it, in the trash too, and one undo puts it back', async () => {
		const people = await createNote(ws, { subnotebookId: house, title: 'People' });
		const sam = await createNote(ws, { subnotebookId: house, title: 'Sam', parentId: people });
		await createNote(ws, { subnotebookId: house, title: 'Number', parentId: sam });
		const gone = await createNote(ws, { subnotebookId: house, title: 'Gone', parentId: people });
		await deleteNote(ws, gone);
		await createNote(ws, { subnotebookId: house, title: 'Paint' });
		await moveNote(ws, people, { subnotebookId: trip, parentId: null, before: null, after: null });
		expect(titles(trip).sort()).toEqual(['Number', 'People', 'Sam']);
		expect(titles(house)).toEqual(['Paint']);
		expect(lib().note(sam)?.parentId).toBe(people);
		expect(lib().note(gone)).toMatchObject({ subnotebookId: trip, parentId: people });
		await engine.undo();
		expect(titles(house)).toHaveLength(4);
		expect(titles(trip)).toEqual([]);
		expect(lib().note(gone)?.subnotebookId).toBe(house);
	});

	it('files what was unfiled, and takes it back out', async () => {
		const id = await createNote(ws, { subnotebookId: null, title: 'Hose' });
		await moveNote(ws, id, { subnotebookId: house, parentId: null, before: null, after: null });
		expect(lib().note(id)).toMatchObject({ subnotebookId: house, unfiledBy: null });
		expect(lib().unfiled()).toEqual([]);
		await moveNote(ws, id, { subnotebookId: null, parentId: null, before: null, after: null });
		expect(lib().note(id)).toMatchObject({ subnotebookId: null, unfiledBy: 'ada' });
	});

	it('leaves the ones that are locked, or have a locked note under them, and says which', async () => {
		const free = await createNote(ws, { subnotebookId: house, title: 'Free' });
		const locked = await createNote(ws, { subnotebookId: house, title: 'Locked' });
		const above = await createNote(ws, { subnotebookId: house, title: 'Above' });
		const under = await createNote(ws, { subnotebookId: house, title: 'Under', parentId: above });
		await setNoteLock(ws, locked, true);
		await setNoteLock(ws, under, true);
		const { moved, stayed } = await moveNotes(ws, [free, locked, above], { subnotebookId: trip });
		expect(moved.map((p) => p.title)).toEqual(['Free']);
		expect(stayed.map((p) => p.title)).toEqual(['Locked', 'Above']);
		expect(titles(trip)).toEqual(['Free']);
		expect(titles(house).sort()).toEqual(['Above', 'Locked', 'Under']);
	});

	it('puts several after what is there, in the order picked, and never one inside itself', async () => {
		const there = await createNote(ws, { subnotebookId: trip, title: 'There' });
		const b = await createNote(ws, { subnotebookId: null, title: 'B' });
		const a = await createNote(ws, { subnotebookId: null, title: 'A' });
		const inside = await createNote(ws, { subnotebookId: null, title: 'Inside', parentId: a });
		await moveNotes(ws, [b, a], { subnotebookId: trip });
		const tops = () =>
			lib()
				.notes(trip)
				.filter((p) => p.parentId === null)
				.map((p) => p.title);
		expect(tops()).toEqual(['There', 'B', 'A']);
		// Under one of those moved: that one stays out of itself.
		expect(
			await moveNotes(ws, [a, b, there], { subnotebookId: null, parentId: inside })
		).toMatchObject({ moved: [{ title: 'B' }, { title: 'There' }], stayed: [] });
		expect(lib().note(b)).toMatchObject({ subnotebookId: trip, parentId: inside });
	});
});

describe('the trash', () => {
	it('takes several notes in one step, one under another once, and leaves locked ones', async () => {
		const top = await createNote(ws, { subnotebookId: house, title: 'Top' });
		const under = await createNote(ws, { subnotebookId: house, title: 'Under', parentId: top });
		const other = await createNote(ws, { subnotebookId: house, title: 'Other' });
		const holds = await createNote(ws, { subnotebookId: house, title: 'Holds' });
		const locked = await createNote(ws, {
			subnotebookId: house,
			title: 'Locked',
			parentId: holds
		});
		await setNoteLock(ws, locked, true);
		const { moved, stayed } = await deleteNotes(ws, [under, top, other, holds]);
		expect(moved.map((p) => p.title).sort()).toEqual(['Other', 'Top']);
		expect(stayed.map((p) => p.title)).toEqual(['Holds']);
		expect(titles(house).sort()).toEqual(['Holds', 'Locked']);
		// At one time, so that the trash has them as they were deleted.
		expect(new Set([top, under, other].map((id) => lib().note(id)?.deletedAt)).size).toBe(1);
		await engine.undo();
		expect(titles(house).sort()).toEqual(['Holds', 'Locked', 'Other', 'Top', 'Under']);
		expect(lib().note(under)?.parentId).toBe(top);
	});

	it('gives a note back with what went with it, those above it and the subnotebook it is in', async () => {
		const people = await createNote(ws, { subnotebookId: house, title: 'People' });
		const sam = await createNote(ws, { subnotebookId: house, title: 'Sam', parentId: people });
		await deleteNote(ws, people);
		expect(titles(house)).toEqual([]);
		await setSubnotebookDeleted(ws, house, true);
		await restoreNote(ws, sam);
		expect(titles(house).sort()).toEqual(['People', 'Sam']);
		expect(lib().subnotebook(house)?.deletedAt).toBeNull();
	});

	it('gives an unfiled note back to Unfiled', async () => {
		const id = await createNote(ws, { subnotebookId: null, title: 'Hose' });
		await deleteNote(ws, id);
		expect(lib().unfiled()).toEqual([]);
		await restoreNote(ws, id);
		expect(titles(null)).toEqual(['Hose']);
	});
});

it('notes whose note above is not on this device show at the top, and are found under none', async () => {
	await engine.mutate(ws, 'note', 'orphan', {
		subnotebook_id: house,
		parent_id: 'not-here',
		title: 'Orphan',
		sort_key: 'a0',
		deleted_at: null
	});
	const { treeItems } = await import('../components/notes/noteList');
	const items = treeItems(lib().notes(house), () => true);
	expect(items.map((i) => [i.note.id, i.depth, i.parent])).toEqual([['orphan', 0, null]]);
	// It can be moved and brought back like any other.
	await moveNotes(ws, ['orphan'], { subnotebookId: trip });
	expect(titles(trip)).toEqual(['Orphan']);
	await deleteNote(ws, 'orphan');
	await restoreNote(ws, 'orphan');
	expect(titles(trip)).toEqual(['Orphan']);
});

describe('templates', () => {
	const born = { id: 'born', name: 'Born', kind: 'date' as const };
	const home = { id: 'home', name: 'Home', kind: 'link' as const };
	async function person() {
		const id = await createTemplate(ws, 'Person');
		await updateTemplate(ws, id, { fields: [born, home], body: '## Notes' });
		return lib().template(id)!;
	}
	const fields = (note: string) =>
		lib()
			.noteFields(note)
			.map((f) => `${f.name}=${f.value}`);

	it('give a note their fields, and change none of it afterward', async () => {
		const template = await person();
		const note = await createNote(ws, { subnotebookId: house, title: 'Sam', template });
		expect(fields(note)).toEqual(['Born=', 'Home=']);
		await setFieldValue(ws, noteFieldId(note, 'born'), 'May 4');
		await updateTemplate(ws, template.id, { fields: [{ ...home, name: 'Lives in' }] });
		expect(fields(note)).toEqual(['Born=May 4', 'Home=']);
		const phone = { id: 'phone', name: 'Phone', kind: 'short_text' as const };
		await addFieldToNotes(ws, phone, [note]);
		await addFieldToNotes(ws, phone, [note]);
		expect(fields(note)).toEqual(['Born=May 4', 'Home=', 'Phone=']);
	});

	it('leave a note what was filled in when it goes by another', async () => {
		const note = await createNote(ws, {
			subnotebookId: null,
			title: 'Sam',
			template: await person()
		});
		await setFieldValue(ws, noteFieldId(note, 'born'), 'May 4');
		await addNoteField(ws, note, { name: 'Car', kind: 'short_text' });
		await setNoteTemplate(ws, note, null);
		expect(fields(note)).toEqual(['Born=May 4', 'Car=']);
		await engine.undo();
		expect(fields(note)).toEqual(['Born=May 4', 'Home=', 'Car=']);
		await moveField(ws, note, noteFieldId(note, 'home'), -1);
		expect(fields(note)).toEqual(['Home=', 'Born=May 4', 'Car=']);
	});

	it('taken off again by undo go only while they are empty, on whichever device', async () => {
		const note = await createNote(ws, { subnotebookId: house, title: 'Sam' });
		await setNoteTemplate(ws, note, await person());
		const id = noteFieldId(note, 'born');
		const filled = 'filled';
		await engine.mutate(ws, 'note_field', filled, {
			...{ note_id: note, field_id: null, name: 'Car', kind: 'short_text' },
			...{ value: 'Red', sort_key: 'z', deleted_at: null }
		});
		const edits = vi.spyOn(engine, 'mutate');
		const deletes = (of: string) =>
			edits.mock.calls
				.filter(([, , which, values]) => which === of && (values as Values).deleted_at)
				.map(([, , , , opts]) => !!opts?.ifBlank);
		await engine.undo();
		await engine.undo();
		expect(fields(note)).toEqual([]);
		expect(deletes(id)).toEqual([true]);
		expect(deletes(filled)).toEqual([false]);
		edits.mockRestore();
	});

	describe('given to one note on two devices while apart', () => {
		const at = (seconds: number) =>
			`${String(Date.now() + seconds * 1000).padStart(13, '0')}-0000-other`;
		const says = (id: string, fields: Values, clock: string) =>
			lib().remote(
				'note_field',
				id,
				fields,
				Object.fromEntries(Object.keys(fields).map((k) => [k, clock]))
			);

		it('show what the other one wrote in them, though it was written first', async () => {
			const note = await createNote(ws, { subnotebookId: house, title: 'Sam' });
			await setNoteTemplate(ws, note, await person());
			const id = noteFieldId(note, 'born');
			// The other device made it at another time, and filled it in, and gave it another name.
			says(
				id,
				{ note_id: note, field_id: 'born', kind: 'date', value: '', name: 'Born' },
				startOf(at(-90))
			);
			says(id, { value: 'May 4' }, at(-60));
			says(id, { name: 'Birthday' }, at(-50));
			expect(fields(note)).toEqual(['Birthday=May 4', 'Home=']);
			// One taken off there before it was made here is here.
			says(id, { deleted_at: new Date().toISOString() }, at(-40));
			expect(fields(note)).toEqual(['Birthday=May 4', 'Home=']);
			// Emptied here by hand it is empty, whatever was written before.
			await setFieldValue(ws, id, '');
			says(id, { value: 'May 5' }, at(-30));
			expect(fields(note)).toEqual(['Birthday=', 'Home=']);
		});

		it('do not take what this one wrote in them', async () => {
			const note = await createNote(ws, { subnotebookId: house, title: 'Sam' });
			await setNoteTemplate(ws, note, await person());
			const id = noteFieldId(note, 'born');
			await setFieldValue(ws, id, 'May 4');
			const start = { note_id: note, field_id: 'born', kind: 'date', value: '', name: 'Born' };
			says(id, start, startOf(at(30)));
			expect(fields(note)).toEqual(['Born=May 4', 'Home=']);
		});
	});
});

it('two thousand notes are listed in a moment', async () => {
	const rows = Array.from({ length: 2000 }, (_, i) => ({
		entity: 'note' as const,
		id: `p${i}`,
		values: { subnotebook_id: house, title: `Note ${i}`, sort_key: 'a0', parent_id: null }
	}));
	await engine.insert(ws, rows);
	const start = performance.now();
	for (let i = 0; i < 10; i++) lib().notes(house);
	expect((performance.now() - start) / 10).toBeLessThan(50);
	expect(lib().noteCount(house)).toBe(2000);
});

describe('notes put away and pinned', () => {
	it('go to the archive with those under them, and come back as they went', async () => {
		const boiler = await createNote(ws, { subnotebookId: house, title: 'Boiler' });
		const manual = await createNote(ws, {
			subnotebookId: house,
			title: 'Manual',
			parentId: boiler
		});
		const old = await createNote(ws, { subnotebookId: house, title: 'Old', parentId: boiler });
		await createNote(ws, { subnotebookId: house, title: 'Roof' });
		await archiveNotes(ws, [old]);
		vi.useFakeTimers({ now: Date.now() + 5000 });
		const tops = await archiveNotes(ws, [boiler, manual]);
		vi.useRealTimers();
		expect(tops.map((n) => n.id)).toEqual([boiler]);
		expect(titles(house)).toEqual(['Roof']);
		expect(lib().note(manual)).toMatchObject({ parentId: boiler, deletedAt: null });

		await unarchiveNote(ws, boiler);
		expect(new Set(titles(house))).toEqual(new Set(['Boiler', 'Manual', 'Roof']));
		// One that was there before stays, and brings those above it when it is taken out.
		expect(lib().note(old)?.archivedAt).toBeTruthy();
		await archiveNotes(ws, [boiler]);
		await unarchiveNote(ws, old);
		expect(lib().note(boiler)?.archivedAt).toBeNull();
	});

	it('are pinned and unpinned in one step, and keep their place', async () => {
		const one = await createNote(ws, { subnotebookId: house, title: 'One' });
		const two = await createNote(ws, { subnotebookId: house, title: 'Two' });
		const { done, undo } = engine.track(() => pinNotes(ws, [one, two], true));
		await done;
		expect(lib().note(two)?.pinnedAt).toBeTruthy();
		const key = lib().note(two)?.sortKey;
		await undo();
		expect(lib().note(one)?.pinnedAt).toBeNull();
		expect(lib().note(two)).toMatchObject({ pinnedAt: null, sortKey: key });
	});
});
