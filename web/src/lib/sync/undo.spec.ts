import { describe, expect, it } from 'vitest';
import { createProject, createSection, deleteSection, restoreSection } from './data';
import { engine } from './engine.svelte';
import type { Entity, Values } from './entities';
import { createPage, setFieldValue, setSpaceDeleted } from './pages';
import { placeOf } from './spaces';

// A sample library keeps edits in memory, so the engine runs without a
// database or a server.
function library() {
	const ws = `undo-${Math.random()}`;
	const replica = engine.sample(ws, []);
	return { ws, title: (id: string) => replica.get('section', id)?.values.title };
}

describe('undo', () => {
	it('takes back the last edit, or group of edits', async () => {
		const { ws, title } = library();
		await engine.mutate(ws, 'section', 'a', { title: 'A', sort_key: 'a0' });
		await engine.mutate(ws, 'section', 'a', { title: 'A2' });
		await engine.group(async () => {
			await engine.mutate(ws, 'section', 'a', { title: 'A3' });
			await engine.mutate(ws, 'section', 'a', { title: 'A4' });
		});
		expect(await engine.undo()).toBe(true);
		expect(title('a')).toBe('A2');
		engine.dropSample(ws);
	});

	it("a tracked edit's undo reverses that edit alone, whatever came after", async () => {
		const { ws, title } = library();
		await engine.mutate(ws, 'section', 'a', { title: 'A', sort_key: 'a0' });
		await engine.mutate(ws, 'section', 'b', { title: 'B', sort_key: 'a1' });
		const first = engine.track(async () => {
			await engine.mutate(ws, 'section', 'a', { title: 'A again' });
			await engine.mutate(ws, 'section', 'next', { title: 'Next', sort_key: 'a2' });
		});
		await first.done;
		const second = engine.track(() => engine.mutate(ws, 'section', 'b', { title: 'B again' }));
		await second.done;
		expect(await first.undo()).toBe(true);
		expect(title('a')).toBe('A');
		expect(engine.replica(ws)?.section('next')?.deletedAt).toBeTruthy();
		expect(title('b')).toBe('B again');
		// Once is all: it is no longer on the undo stack either.
		expect(await first.undo()).toBe(false);
		expect(await engine.undo()).toBe(true);
		expect(title('b')).toBe('B');
		engine.dropSample(ws);
	});

	it('an undo pressed before the edit lands waits for it', async () => {
		const { ws, title } = library();
		await engine.mutate(ws, 'section', 'a', { title: 'A', sort_key: 'a0' });
		const { undo } = engine.track(() => engine.mutate(ws, 'section', 'a', { title: 'A2' }));
		expect(await undo()).toBe(true);
		expect(title('a')).toBe('A');
		engine.dropSample(ws);
	});

	it('sends new rows to the trash at one time, so a chapter comes back with its scenes', async () => {
		const { ws } = library();
		let chapter = '';
		await engine.group(async () => {
			chapter = await createSection(ws, 'p', { kind: 'chapter' });
			await new Promise((r) => setTimeout(r, 5));
			await createSection(ws, 'p', { kind: 'scene', parentId: chapter });
		});
		await engine.undo();
		expect(engine.replica(ws)!.sections('p')).toEqual([]);
		await restoreSection(ws, chapter);
		expect(engine.replica(ws)!.sections('p')).toHaveLength(2);
		engine.dropSample(ws);
	});

	it('two groups at once each end for themselves', async () => {
		const { ws, title } = library();
		const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
		await engine.mutate(ws, 'section', 'a', { title: 'A', sort_key: 'a0' });
		await engine.mutate(ws, 'section', 'b', { title: 'B', sort_key: 'a1' });
		await Promise.all([
			engine.group(async () => {
				await engine.mutate(ws, 'section', 'a', { title: 'One' });
				await wait(5);
			}),
			engine.group(async () => {
				await engine.mutate(ws, 'section', 'b', { title: 'Two' });
				await wait(20);
			})
		]);
		await engine.mutate(ws, 'section', 'a', { title: 'Later' });
		await engine.mutate(ws, 'section', 'a', { title: 'Last' });
		await engine.undo();
		expect(title('a')).toBe('Later');
		engine.dropSample(ws);
	});

	it('a section brought back in a change to several is a step that ends', async () => {
		const { ws, title } = library();
		const id = await createSection(ws, 'p', { kind: 'scene' });
		await engine.mutate(ws, 'section', id, { deleted_at: new Date().toISOString() });
		let back: Promise<unknown> = Promise.resolve();
		await engine.together(ws, () => {
			back = restoreSection(ws, id);
		});
		await back;
		await engine.mutate(ws, 'section', id, { title: 'Later' });
		await engine.mutate(ws, 'section', id, { title: 'Last' });
		await engine.undo();
		expect(title(id)).toBe('Later');
		engine.dropSample(ws);
	});
});

describe('the undo of the keyboard, once something has been written', () => {
	/** Text typed on this device, which is no step of the app's undo. */
	const type = (ws: string, entity: 'section' | 'page', id: string) =>
		engine.mutate(
			ws,
			`${entity}_update`,
			crypto.randomUUID(),
			{ [`${entity}_id`]: id, data: 'AAA=', deleted_at: null },
			{ undoable: false }
		);
	/** The same change made by someone else. */
	const theirs = (ws: string, entity: Entity, id: string, fields: Values) => {
		const hlc = engine.replica(ws)!.clock.tick();
		const clocks = Object.fromEntries(Object.keys(fields).map((k) => [k, hlc]));
		engine.replica(ws)!.remote(entity, id, fields, clocks);
	};

	it('leaves a new book and a new scene where they are', async () => {
		const { ws, title } = library();
		const replica = engine.replica(ws)!;
		const book = await createProject(ws, { name: 'Low Water', type: 'novel' });
		const first = replica.sections(book).find((s) => s.kind === 'scene')!.id;
		// Not written in: it goes.
		const other = await createSection(ws, book, { kind: 'scene' });
		expect(await engine.undo()).toBe(true);
		expect(replica.section(other)?.deletedAt).toBeTruthy();
		await type(ws, 'section', first);
		for (let i = 0; i < 3; i++) expect(await engine.undo()).toBe(false);
		expect(replica.project(book)).toBeTruthy();
		expect(replica.sections(book)).toHaveLength(2);
		// What is done after it can still be taken back.
		await engine.mutate(ws, 'section', first, { title: 'The gate' });
		expect(await engine.undo()).toBe(true);
		expect(title(first)).toBe('');
		expect(await engine.undo()).toBe(false);
		engine.dropSample(ws);
	});

	it('takes back a new book nobody wrote in, though its bible was looked at', async () => {
		const { ws } = library();
		const book = await createProject(ws, { name: 'Low Water', type: 'novel' });
		const { id, kind } = placeOf({ kind: 'project', id: book }, 'bible');
		await engine.mutate(ws, 'space', id, { kind, project_id: book }, { undoable: false });
		expect(await engine.undo()).toBe(true);
		expect(engine.replica(ws)!.project(book)).toBeFalsy();
		engine.dropSample(ws);
	});

	it('leaves a page with text, a field filled in elsewhere, or a drawing', async () => {
		const template = {
			id: 't',
			fields: [{ id: 'f', name: 'Age', kind: 'short_text' }]
		} as unknown as NonNullable<Parameters<typeof createPage>[2]['template']>;
		for (const how of ['nothing', 'text', 'field', 'their title', 'drawing']) {
			const { ws } = library();
			const replica = engine.replica(ws)!;
			const book = await createProject(ws, { name: 'Low Water', type: 'novel' });
			for (const kind of ['bible', 'notes'] as const) {
				const place = placeOf({ kind: 'project', id: book }, kind);
				const page = await createPage(ws, place, { title: 'Maren', template });
				const field = replica.pageFields(page)[0].id;
				// One filled in here is a step of its own, and goes first.
				await setFieldValue(ws, field, '30');
				expect(await engine.undo()).toBe(true);
				if (how === 'text') await type(ws, 'page', page);
				if (how === 'field') theirs(ws, 'page_field', field, { value: '41' });
				if (how === 'their title') theirs(ws, 'page', page, { title: 'Maren Voss' });
				if (how === 'drawing')
					theirs(ws, 'page_drawing', `d-${page}`, { page_id: page, name: 'Map', deleted_at: null });
				expect(await engine.undo(), `${kind}: ${how}`).toBe(how === 'nothing');
				expect(!!replica.page(page)?.deletedAt).toBe(how === 'nothing');
			}
			engine.dropSample(ws);
		}
	});

	it('leaves an import, and a scene brought back, that were written in since', async () => {
		const { ws } = library();
		const replica = engine.replica(ws)!;
		const bringIn = () => {
			const id = crypto.randomUUID();
			// The sections and their text in one write, as an import makes them.
			const edit = engine.track(() =>
				engine.together(ws, () => {
					void engine.mutate(ws, 'section', id, { project_id: 'p', kind: 'scene', sort_key: 'a0' });
					void type(ws, 'section', id);
				})
			);
			return { id, ...edit };
		};
		const one = bringIn();
		await one.done;
		expect(await engine.undo()).toBe(true);
		expect(replica.section(one.id)?.deletedAt).toBeTruthy();

		const two = bringIn();
		await two.done;
		await type(ws, 'section', two.id);
		expect(await engine.undo()).toBe(false);
		// The one on the message says what it takes back. The trash gives back every word.
		expect(await two.undo()).toBe(true);
		expect(replica.section(two.id)?.deletedAt).toBeTruthy();
		await restoreSection(ws, two.id);
		expect(replica.section(two.id)?.deletedAt).toBeFalsy();
		expect(replica.sectionUpdates(two.id)).toHaveLength(2);

		// Brought back and untouched, it can go again; written in, it stays.
		expect(await engine.undo()).toBe(true);
		await restoreSection(ws, two.id);
		await type(ws, 'section', two.id);
		expect(await engine.undo()).toBe(false);
		expect(replica.section(two.id)?.deletedAt).toBeFalsy();
		engine.dropSample(ws);
	});

	it('leaves a bible brought back from the trash and written in since', async () => {
		const { ws } = library();
		const replica = engine.replica(ws)!;
		const bible = placeOf({ kind: 'project', id: 'p' }, 'bible');
		const page = await createPage(ws, bible, { title: 'Maren' });
		await type(ws, 'page', page);
		await setSpaceDeleted(ws, bible.id, true);
		await setSpaceDeleted(ws, bible.id, false);
		expect(await engine.undo()).toBe(true);
		expect(replica.space(bible.id)?.deletedAt).toBeTruthy();
		await setSpaceDeleted(ws, bible.id, false);
		await type(ws, 'page', page);
		expect(await engine.undo()).toBe(false);
		expect(replica.space(bible.id)?.deletedAt).toBeFalsy();
		engine.dropSample(ws);
	});

	it('brings a section and its pictures back in one step, that ends at once', async () => {
		const { ws, title } = library();
		const replica = engine.replica(ws)!;
		const id = await createSection(ws, 'p', { kind: 'scene' });
		await deleteSection(ws, id);
		const at = replica.section(id)!.deletedAt!;
		// The server writes the time its own way.
		theirs(ws, 'file', 'pic', { project_id: 'p', deleted_at: at.replace('Z', '+00:00') });
		const back = restoreSection(ws, id);
		expect(replica.section(id)?.deletedAt).toBeFalsy();
		expect(replica.file('pic')?.deletedAt).toBeFalsy();
		// While it still looks for pictures on this device.
		await engine.mutate(ws, 'section', id, { title: 'Meanwhile' });
		await back;
		expect(await engine.undo()).toBe(true);
		expect(title(id)).toBe('');
		expect(replica.section(id)?.deletedAt).toBeFalsy();
		engine.dropSample(ws);
	});
});
