import { describe, expect, it } from 'vitest';
import { createProject } from './data';
import { engine } from './engine.svelte';
import type { Entity, Values } from './entities';
import { createPage, deletePage, movePages, restorePage, setFieldValue } from './pages';

// A sample library keeps edits in memory, so the engine runs without a
// database or a server.
function library() {
	const ws = `undo-${Math.random()}`;
	const replica = engine.sample(ws, []);
	return { ws, title: (id: string) => replica.get('page', id)?.values.title };
}

describe('undo', () => {
	it('takes back the last edit, or group of edits', async () => {
		const { ws, title } = library();
		await engine.mutate(ws, 'page', 'a', { title: 'A', sort_key: 'a0' });
		await engine.mutate(ws, 'page', 'a', { title: 'A2' });
		await engine.group(async () => {
			await engine.mutate(ws, 'page', 'a', { title: 'A3' });
			await engine.mutate(ws, 'page', 'a', { title: 'A4' });
		});
		expect(await engine.undo()).toBe(true);
		expect(title('a')).toBe('A2');
		engine.dropSample(ws);
	});

	it("a tracked edit's undo reverses that edit alone, whatever came after", async () => {
		const { ws, title } = library();
		await engine.mutate(ws, 'page', 'a', { title: 'A', sort_key: 'a0' });
		await engine.mutate(ws, 'page', 'b', { title: 'B', sort_key: 'a1' });
		const first = engine.track(async () => {
			await engine.mutate(ws, 'page', 'a', { title: 'A again' });
			await engine.mutate(ws, 'page', 'next', { title: 'Next', sort_key: 'a2' });
		});
		await first.done;
		const second = engine.track(() => engine.mutate(ws, 'page', 'b', { title: 'B again' }));
		await second.done;
		expect(await first.undo()).toBe(true);
		expect(title('a')).toBe('A');
		expect(engine.replica(ws)?.page('next')?.deletedAt).toBeTruthy();
		expect(title('b')).toBe('B again');
		// Once is all: it is no longer on the undo stack either.
		expect(await first.undo()).toBe(false);
		expect(await engine.undo()).toBe(true);
		expect(title('b')).toBe('B');
		engine.dropSample(ws);
	});

	it('an undo pressed before the edit lands waits for it', async () => {
		const { ws, title } = library();
		await engine.mutate(ws, 'page', 'a', { title: 'A', sort_key: 'a0' });
		const { undo } = engine.track(() => engine.mutate(ws, 'page', 'a', { title: 'A2' }));
		expect(await undo()).toBe(true);
		expect(title('a')).toBe('A');
		engine.dropSample(ws);
	});

	it('sends new rows to the trash at one time, so a page comes back with those under it', async () => {
		const { ws } = library();
		let above = '';
		await engine.group(async () => {
			above = await createPage(ws, { projectId: 'p' });
			await new Promise((r) => setTimeout(r, 5));
			await createPage(ws, { projectId: 'p', parentId: above });
		});
		await engine.undo();
		expect(engine.replica(ws)!.pages('p')).toEqual([]);
		await restorePage(ws, above);
		expect(engine.replica(ws)!.pages('p')).toHaveLength(2);
		engine.dropSample(ws);
	});

	it('two groups at once each end for themselves', async () => {
		const { ws, title } = library();
		const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
		await engine.mutate(ws, 'page', 'a', { title: 'A', sort_key: 'a0' });
		await engine.mutate(ws, 'page', 'b', { title: 'B', sort_key: 'a1' });
		await Promise.all([
			engine.group(async () => {
				await engine.mutate(ws, 'page', 'a', { title: 'One' });
				await wait(5);
			}),
			engine.group(async () => {
				await engine.mutate(ws, 'page', 'b', { title: 'Two' });
				await wait(20);
			})
		]);
		await engine.mutate(ws, 'page', 'a', { title: 'Later' });
		await engine.mutate(ws, 'page', 'a', { title: 'Last' });
		await engine.undo();
		expect(title('a')).toBe('Later');
		engine.dropSample(ws);
	});

	it('a page brought back in a change to several is a step that ends', async () => {
		const { ws, title } = library();
		const id = await createPage(ws, { projectId: 'p' });
		await deletePage(ws, id);
		let back: Promise<unknown> = Promise.resolve();
		await engine.together(ws, () => {
			back = restorePage(ws, id);
		});
		await back;
		await engine.mutate(ws, 'page', id, { title: 'Later' });
		await engine.mutate(ws, 'page', id, { title: 'Last' });
		await engine.undo();
		expect(title(id)).toBe('Later');
		engine.dropSample(ws);
	});

	it('puts every one of several moved back where it was, at one press', async () => {
		const { ws } = library();
		const replica = engine.replica(ws)!;
		const top = await createPage(ws, { projectId: null, title: 'Trip' });
		const under = await createPage(ws, { projectId: null, parentId: top, title: 'Packing' });
		const other = await createPage(ws, { projectId: 'p', title: 'Paint' });
		const one = await createPage(ws, { projectId: 'p', parentId: other, title: 'Blue' });
		const places = () =>
			[top, under, other, one].map((id) => {
				const p = replica.page(id)!;
				return [p.projectId, p.unfiledBy, p.parentId, p.sortKey];
			});
		const was = places();
		const { moved } = await movePages(ws, [top, under, one], { projectId: 'q' });
		// What is under one of them goes along, and is not moved by itself.
		expect(moved.map((p) => p.title)).toEqual(['Trip', 'Blue']);
		expect(places().map(([project]) => project)).toEqual(['q', 'q', 'p', 'q']);
		expect(replica.page(under)?.parentId).toBe(top);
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
			'page_update',
			crypto.randomUUID(),
			{ page_id: id, data: 'AAA=', deleted_at: null },
			{ undoable: false }
		);
	/** The same change made by someone else. */
	const theirs = (ws: string, entity: Entity, id: string, fields: Values) => {
		const hlc = engine.replica(ws)!.clock.tick();
		const clocks = Object.fromEntries(Object.keys(fields).map((k) => [k, hlc]));
		engine.replica(ws)!.remote(entity, id, fields, clocks);
	};

	it('leaves a new project and a new page where they are', async () => {
		const { ws, title } = library();
		const replica = engine.replica(ws)!;
		const house = await createProject(ws, { name: 'House' });
		const first = await createPage(ws, { projectId: house });
		// Not written in: it goes.
		const other = await createPage(ws, { projectId: house });
		expect(await engine.undo()).toBe(true);
		expect(replica.page(other)?.deletedAt).toBeTruthy();
		await type(ws, first);
		for (let i = 0; i < 3; i++) expect(await engine.undo()).toBe(false);
		expect(replica.project(house)).toBeTruthy();
		expect(replica.pages(house)).toHaveLength(1);
		// What is done after it can still be taken back.
		await engine.mutate(ws, 'page', first, { title: 'Paint' });
		expect(await engine.undo()).toBe(true);
		expect(title(first)).toBe('');
		expect(await engine.undo()).toBe(false);
		engine.dropSample(ws);
	});

	it('takes back a new project nobody wrote in', async () => {
		const { ws } = library();
		const house = await createProject(ws, { name: 'House' });
		expect(await engine.undo()).toBe(true);
		expect(engine.replica(ws)!.project(house)).toBeFalsy();
		engine.dropSample(ws);
	});

	it('leaves a page with text, a field filled in elsewhere, or a drawing', async () => {
		const template = {
			id: 't',
			fields: [{ id: 'f', name: 'Age', kind: 'short_text' }]
		} as unknown as NonNullable<Parameters<typeof createPage>[1]['template']>;
		for (const how of ['nothing', 'text', 'field', 'their title', 'drawing'])
			for (const projectId of [null, 'p']) {
				const { ws } = library();
				const replica = engine.replica(ws)!;
				const page = await createPage(ws, { projectId, title: 'Sam', template });
				const field = replica.pageFields(page)[0].id;
				// One filled in here is a step of its own, and goes first.
				await setFieldValue(ws, field, '30');
				expect(await engine.undo()).toBe(true);
				if (how === 'text') await type(ws, page);
				if (how === 'field') theirs(ws, 'page_field', field, { value: '41' });
				if (how === 'their title') theirs(ws, 'page', page, { title: 'Sam Rivera' });
				if (how === 'drawing')
					theirs(ws, 'page_drawing', `d-${page}`, { page_id: page, name: 'Map', deleted_at: null });
				expect(await engine.undo(), `${projectId}: ${how}`).toBe(how === 'nothing');
				expect(!!replica.page(page)?.deletedAt).toBe(how === 'nothing');
				engine.dropSample(ws);
			}
	});

	it('leaves an import, and a page brought back, that were written in since', async () => {
		const { ws } = library();
		const replica = engine.replica(ws)!;
		const bringIn = () => {
			const id = crypto.randomUUID();
			// The pages and their text in one write, as an import makes them.
			const edit = engine.track(() =>
				engine.together(ws, () => {
					void engine.mutate(ws, 'page', id, { project_id: 'p', sort_key: 'a0' });
					void type(ws, id);
				})
			);
			return { id, ...edit };
		};
		const one = bringIn();
		await one.done;
		expect(await engine.undo()).toBe(true);
		expect(replica.page(one.id)?.deletedAt).toBeTruthy();

		const two = bringIn();
		await two.done;
		await type(ws, two.id);
		expect(await engine.undo()).toBe(false);
		// The one on the message says what it takes back. The trash gives back every word.
		expect(await two.undo()).toBe(true);
		expect(replica.page(two.id)?.deletedAt).toBeTruthy();
		await restorePage(ws, two.id);
		expect(replica.page(two.id)?.deletedAt).toBeFalsy();
		expect(replica.pageUpdates(two.id)).toHaveLength(2);

		// Brought back and untouched, it can go again; written in, it stays.
		expect(await engine.undo()).toBe(true);
		await restorePage(ws, two.id);
		await type(ws, two.id);
		expect(await engine.undo()).toBe(false);
		expect(replica.page(two.id)?.deletedAt).toBeFalsy();
		engine.dropSample(ws);
	});
});
