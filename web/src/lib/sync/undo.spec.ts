import { describe, expect, it, vi } from 'vitest';
import { createSubnotebook } from './data';
import { engine } from './engine.svelte';
import type { Entity, Values } from './entities';
import {
	createNote,
	deleteNote,
	moveNotes,
	restoreNote,
	setFieldValue,
	setNoteTitle
} from './notes';

// A sample notebook keeps edits in memory, so the engine runs without a
// database or a server.
function notebook() {
	const ws = `undo-${Math.random()}`;
	const replica = engine.sample(ws, []);
	return { ws, title: (id: string) => replica.get('note', id)?.values.title };
}

describe('undo', () => {
	it('takes back the last edit, or group of edits', async () => {
		const { ws, title } = notebook();
		await engine.mutate(ws, 'note', 'a', { title: 'A', sort_key: 'a0' });
		await engine.mutate(ws, 'note', 'a', { title: 'A2' });
		await engine.group(async () => {
			await engine.mutate(ws, 'note', 'a', { title: 'A3' });
			await engine.mutate(ws, 'note', 'a', { title: 'A4' });
		});
		expect(await engine.undo()).toBe(true);
		expect(title('a')).toBe('A2');
		engine.dropSample(ws);
	});

	it('takes back a title typed without a pause as one, and no more', async () => {
		vi.useFakeTimers();
		try {
			const { ws, title } = notebook();
			const type = async (...saved: string[]) => {
				for (const words of saved) {
					await setNoteTitle(ws, 'a', words, { typing: true });
					vi.advanceTimersByTime(600);
				}
			};
			await engine.mutate(ws, 'note', 'a', { title: 'Boats', sort_key: 'a0' });
			await type('Boats a', 'Boats at', 'Boats at sea');
			// Someone thinks about it, and goes on.
			vi.advanceTimersByTime(1000);
			await type('Boats at sea, a', 'Boats at sea, again');
			// Another edit between is another step, however soon it comes.
			await engine.mutate(ws, 'note', 'a', { color: 'blue' });
			await type('Boats');
			// So is what is typed after the field was left, though it is the same field.
			engine.typed();
			await type('Boa', 'Bo');
			for (const before of [
				'Boats',
				'Boats at sea, again',
				'Boats at sea, again',
				'Boats at sea',
				'Boats'
			]) {
				expect(await engine.undo()).toBe(true);
				expect(title('a')).toBe(before);
			}
			engine.dropSample(ws);
		} finally {
			vi.useRealTimers();
		}
	});

	it('takes back each of two fields left one after the other as one step', async () => {
		vi.useFakeTimers();
		try {
			const { Draft } = await import('../components/notes/draft.svelte');
			const { ws, title } = notebook();
			const field = (id: string) =>
				new Draft((text) => void setNoteTitle(ws, id, text, { typing: true }));
			for (const id of ['a', 'b'])
				await engine.mutate(ws, 'note', id, { title: 'Before', sort_key: 'a0' });
			const [a, b] = [field('a'), field('b')];
			for (const one of [a, b]) {
				for (const text of ['L', 'Lo', 'Low']) {
					one.typed(text);
					await vi.advanceTimersByTimeAsync(400);
				}
				one.typed('Low tide');
				one.left();
			}
			// Left once more by the way it is closed.
			a.left();
			b.left();
			expect([title('a'), title('b')]).toEqual(['Low tide', 'Low tide']);
			expect(await engine.undo()).toBe(true);
			expect([title('a'), title('b')]).toEqual(['Low tide', 'Before']);
			expect(await engine.undo()).toBe(true);
			expect([title('a'), title('b')]).toEqual(['Before', 'Before']);
			engine.dropSample(ws);
		} finally {
			vi.useRealTimers();
		}
	});

	it("a tracked edit's undo reverses that edit alone, whatever came after", async () => {
		const { ws, title } = notebook();
		await engine.mutate(ws, 'note', 'a', { title: 'A', sort_key: 'a0' });
		await engine.mutate(ws, 'note', 'b', { title: 'B', sort_key: 'a1' });
		const first = engine.track(async () => {
			await engine.mutate(ws, 'note', 'a', { title: 'A again' });
			await engine.mutate(ws, 'note', 'next', { title: 'Next', sort_key: 'a2' });
		});
		await first.done;
		const second = engine.track(() => engine.mutate(ws, 'note', 'b', { title: 'B again' }));
		await second.done;
		expect(await first.undo()).toBe(true);
		expect(title('a')).toBe('A');
		expect(engine.replica(ws)?.note('next')?.deletedAt).toBeTruthy();
		expect(title('b')).toBe('B again');
		// Once is all: it is no longer on the undo stack either.
		expect(await first.undo()).toBe(false);
		expect(await engine.undo()).toBe(true);
		expect(title('b')).toBe('B');
		engine.dropSample(ws);
	});

	it('an undo pressed before the edit lands waits for it', async () => {
		const { ws, title } = notebook();
		await engine.mutate(ws, 'note', 'a', { title: 'A', sort_key: 'a0' });
		const { undo } = engine.track(() => engine.mutate(ws, 'note', 'a', { title: 'A2' }));
		expect(await undo()).toBe(true);
		expect(title('a')).toBe('A');
		engine.dropSample(ws);
	});

	it('sends new rows to the trash at one time, so a note comes back with those under it', async () => {
		const { ws } = notebook();
		let above = '';
		await engine.group(async () => {
			above = await createNote(ws, { subnotebookId: 'p' });
			await new Promise((r) => setTimeout(r, 5));
			await createNote(ws, { subnotebookId: 'p', parentId: above });
		});
		await engine.undo();
		expect(engine.replica(ws)!.notes('p')).toEqual([]);
		await restoreNote(ws, above);
		expect(engine.replica(ws)!.notes('p')).toHaveLength(2);
		engine.dropSample(ws);
	});

	it('two groups at once each end for themselves', async () => {
		const { ws, title } = notebook();
		const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
		await engine.mutate(ws, 'note', 'a', { title: 'A', sort_key: 'a0' });
		await engine.mutate(ws, 'note', 'b', { title: 'B', sort_key: 'a1' });
		await Promise.all([
			engine.group(async () => {
				await engine.mutate(ws, 'note', 'a', { title: 'One' });
				await wait(5);
			}),
			engine.group(async () => {
				await engine.mutate(ws, 'note', 'b', { title: 'Two' });
				await wait(20);
			})
		]);
		await engine.mutate(ws, 'note', 'a', { title: 'Later' });
		await engine.mutate(ws, 'note', 'a', { title: 'Last' });
		await engine.undo();
		expect(title('a')).toBe('Later');
		engine.dropSample(ws);
	});

	it('a note brought back in a change to several is a step that ends', async () => {
		const { ws, title } = notebook();
		const id = await createNote(ws, { subnotebookId: 'p' });
		await deleteNote(ws, id);
		let back: Promise<unknown> = Promise.resolve();
		await engine.together(ws, () => {
			back = restoreNote(ws, id);
		});
		await back;
		await engine.mutate(ws, 'note', id, { title: 'Later' });
		await engine.mutate(ws, 'note', id, { title: 'Last' });
		await engine.undo();
		expect(title(id)).toBe('Later');
		engine.dropSample(ws);
	});

	it('puts every one of several moved back where it was, at one press', async () => {
		const { ws } = notebook();
		const replica = engine.replica(ws)!;
		const top = await createNote(ws, { subnotebookId: null, title: 'Trip' });
		const under = await createNote(ws, { subnotebookId: null, parentId: top, title: 'Packing' });
		const other = await createNote(ws, { subnotebookId: 'p', title: 'Paint' });
		const one = await createNote(ws, { subnotebookId: 'p', parentId: other, title: 'Blue' });
		const places = () =>
			[top, under, other, one].map((id) => {
				const p = replica.note(id)!;
				return [p.subnotebookId, p.unfiledBy, p.parentId, p.sortKey];
			});
		const was = places();
		const { moved } = await moveNotes(ws, [top, under, one], { subnotebookId: 'q' });
		// What is under one of them goes along, and is not moved by itself.
		expect(moved.map((p) => p.title)).toEqual(['Trip', 'Blue']);
		expect(places().map(([subnotebook]) => subnotebook)).toEqual(['q', 'q', 'p', 'q']);
		expect(replica.note(under)?.parentId).toBe(top);
		expect(await engine.undo()).toBe(true);
		expect(places()).toEqual(was);
		engine.dropSample(ws);
	});
});

describe('the undo of the keyboard, once something has been written', () => {
	/** Text typed on this device, which is no step of the app's undo. */
	const type = (ws: string, id: string) =>
		engine.mutate(
			ws,
			'note_update',
			crypto.randomUUID(),
			{ note_id: id, data: 'AAA=', deleted_at: null },
			{ undoable: false }
		);
	/** The same change made by someone else. */
	const theirs = (ws: string, entity: Entity, id: string, fields: Values) => {
		const hlc = engine.replica(ws)!.clock.tick();
		const clocks = Object.fromEntries(Object.keys(fields).map((k) => [k, hlc]));
		engine.replica(ws)!.remote(entity, id, fields, clocks);
	};

	it('leaves a new subnotebook and a new note where they are', async () => {
		const { ws, title } = notebook();
		const replica = engine.replica(ws)!;
		const house = await createSubnotebook(ws, { name: 'House' });
		const first = await createNote(ws, { subnotebookId: house });
		// Not written in: it goes.
		const other = await createNote(ws, { subnotebookId: house });
		expect(await engine.undo()).toBe(true);
		expect(replica.note(other)?.deletedAt).toBeTruthy();
		await type(ws, first);
		for (let i = 0; i < 3; i++) expect(await engine.undo()).toBe(false);
		expect(replica.subnotebook(house)).toBeTruthy();
		expect(replica.notes(house)).toHaveLength(1);
		// What is done after it can still be taken back.
		await engine.mutate(ws, 'note', first, { title: 'Paint' });
		expect(await engine.undo()).toBe(true);
		expect(title(first)).toBe('');
		expect(await engine.undo()).toBe(false);
		engine.dropSample(ws);
	});

	it('takes back a new subnotebook nobody wrote in', async () => {
		const { ws } = notebook();
		const house = await createSubnotebook(ws, { name: 'House' });
		expect(await engine.undo()).toBe(true);
		expect(engine.replica(ws)!.subnotebook(house)).toBeFalsy();
		engine.dropSample(ws);
	});

	it('leaves a note with text, a field filled in elsewhere, or a drawing', async () => {
		const template = {
			id: 't',
			fields: [{ id: 'f', name: 'Age', kind: 'short_text' }]
		} as unknown as NonNullable<Parameters<typeof createNote>[1]['template']>;
		for (const how of ['nothing', 'text', 'field', 'their title', 'drawing'])
			for (const subnotebookId of [null, 'p']) {
				const { ws } = notebook();
				const replica = engine.replica(ws)!;
				const note = await createNote(ws, { subnotebookId, title: 'Sam', template });
				const field = replica.noteFields(note)[0].id;
				// One filled in here is a step of its own, and goes first.
				await setFieldValue(ws, field, '30');
				expect(await engine.undo()).toBe(true);
				if (how === 'text') await type(ws, note);
				if (how === 'field') theirs(ws, 'note_field', field, { value: '41' });
				if (how === 'their title') theirs(ws, 'note', note, { title: 'Sam Rivera' });
				if (how === 'drawing')
					theirs(ws, 'note_drawing', `d-${note}`, { note_id: note, name: 'Map', deleted_at: null });
				expect(await engine.undo(), `${subnotebookId}: ${how}`).toBe(how === 'nothing');
				expect(!!replica.note(note)?.deletedAt).toBe(how === 'nothing');
				engine.dropSample(ws);
			}
	});

	it('leaves an import, and a note brought back, that were written in since', async () => {
		const { ws } = notebook();
		const replica = engine.replica(ws)!;
		const bringIn = () => {
			const id = crypto.randomUUID();
			// The notes and their text in one write, as an import makes them.
			const edit = engine.track(() =>
				engine.together(ws, () => {
					void engine.mutate(ws, 'note', id, { subnotebook_id: 'p', sort_key: 'a0' });
					void type(ws, id);
				})
			);
			return { id, ...edit };
		};
		const one = bringIn();
		await one.done;
		expect(await engine.undo()).toBe(true);
		expect(replica.note(one.id)?.deletedAt).toBeTruthy();

		const two = bringIn();
		await two.done;
		await type(ws, two.id);
		expect(await engine.undo()).toBe(false);
		// The one on the message says what it takes back. The trash gives back every word.
		expect(await two.undo()).toBe(true);
		expect(replica.note(two.id)?.deletedAt).toBeTruthy();
		await restoreNote(ws, two.id);
		expect(replica.note(two.id)?.deletedAt).toBeFalsy();
		expect(replica.noteUpdates(two.id)).toHaveLength(2);

		// Brought back and untouched, it can go again; written in, it stays.
		expect(await engine.undo()).toBe(true);
		await restoreNote(ws, two.id);
		await type(ws, two.id);
		expect(await engine.undo()).toBe(false);
		expect(replica.note(two.id)?.deletedAt).toBeFalsy();
		engine.dropSample(ws);
	});
});
