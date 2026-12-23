import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { linkChoices } from '../docs/mentions';
import { pageHref, pageTitle, UNFILED, whereIs } from '../pages';
import { createProject, setProjectDeleted } from './data';
import { engine } from './engine.svelte';
import {
	addFieldToPages,
	addPageField,
	cleanNames,
	createPage,
	createTemplate,
	deletePage,
	moveField,
	movePage,
	movePages,
	restorePage,
	setAliases,
	setFieldValue,
	setPageLock,
	setPageTemplate,
	updateTemplate
} from './pages';
import { pageFieldId } from './workedids';

// A sample library keeps edits in memory, so the engine runs without a
// database or a server: what is tested is what a device shows by itself.
let ws = '';
const lib = () => engine.replica(ws)!;
let house = '';
let trip = '';
const titles = (projectId: string | null) =>
	lib()
		.pages(projectId)
		.map((p) => p.title);

beforeEach(async () => {
	ws = `pages-${Math.random()}`;
	engine.user = 'ada';
	engine.sample(ws, []);
	house = await createProject(ws, { name: 'House' });
	trip = await createProject(ws, { name: 'Trip' });
});
afterEach(() => {
	engine.dropSample(ws);
	engine.user = null;
});

describe('a page', () => {
	it('is made in a project, or in the Unfiled of whoever makes it, and one undo takes it back', async () => {
		const filed = await createPage(ws, { projectId: house, title: ' Paint ' });
		expect(lib().page(filed)).toMatchObject({
			title: 'Paint',
			projectId: house,
			unfiledBy: null,
			createdBy: 'ada',
			parentId: null,
			templateId: null
		});
		const loose = await createPage(ws, { projectId: null });
		expect(lib().page(loose)).toMatchObject({ projectId: null, unfiledBy: 'ada', title: '' });
		expect(whereIs(lib(), lib().page(loose)!)).toBe(UNFILED);
		await engine.undo();
		expect(lib().unfiled()).toEqual([]);
		expect(titles(house)).toEqual(['Paint']);
	});

	it('is where the page it is under is, whatever is asked for', async () => {
		const above = await createPage(ws, { projectId: trip, title: 'Rome' });
		const id = await createPage(ws, { projectId: null, parentId: above, title: 'Hotels' });
		expect(lib().page(id)).toMatchObject({ projectId: trip, unfiledBy: null, parentId: above });
	});

	it('goes by its first line while it has no title', async () => {
		const id = await createPage(ws, { projectId: null, body: '## Ask about *the hose*\n\nSoon.' });
		expect(pageTitle(lib().page(id)!)).toBe('Ask about the hose');
	});

	it('has an address that says nothing of where it is, and is found by other names', async () => {
		const id = await createPage(ws, { projectId: house, title: 'Sam Rivera' });
		await setAliases(ws, id, ['the plumber']);
		expect(pageHref({ id })).toBe(`/pages?page=${id}`);
		expect(whereIs(lib(), lib().page(id)!)).toBe('House');
		expect(linkChoices(lib(), 'plum')).toMatchObject([
			{ id, title: 'Sam Rivera', href: `/pages?page=${id}` }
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
	it('takes a page and all that is under it, in the trash too, and one undo puts it back', async () => {
		const people = await createPage(ws, { projectId: house, title: 'People' });
		const sam = await createPage(ws, { projectId: house, title: 'Sam', parentId: people });
		await createPage(ws, { projectId: house, title: 'Number', parentId: sam });
		const gone = await createPage(ws, { projectId: house, title: 'Gone', parentId: people });
		await deletePage(ws, gone);
		await createPage(ws, { projectId: house, title: 'Paint' });
		await movePage(ws, people, { projectId: trip, parentId: null, before: null, after: null });
		expect(titles(trip).sort()).toEqual(['Number', 'People', 'Sam']);
		expect(titles(house)).toEqual(['Paint']);
		expect(lib().page(sam)?.parentId).toBe(people);
		expect(lib().page(gone)).toMatchObject({ projectId: trip, parentId: people });
		await engine.undo();
		expect(titles(house)).toHaveLength(4);
		expect(titles(trip)).toEqual([]);
		expect(lib().page(gone)?.projectId).toBe(house);
	});

	it('files what was unfiled, and takes it back out', async () => {
		const id = await createPage(ws, { projectId: null, title: 'Hose' });
		await movePage(ws, id, { projectId: house, parentId: null, before: null, after: null });
		expect(lib().page(id)).toMatchObject({ projectId: house, unfiledBy: null });
		expect(lib().unfiled()).toEqual([]);
		await movePage(ws, id, { projectId: null, parentId: null, before: null, after: null });
		expect(lib().page(id)).toMatchObject({ projectId: null, unfiledBy: 'ada' });
	});

	it('leaves the ones that are locked, or have a locked page under them, and says which', async () => {
		const free = await createPage(ws, { projectId: house, title: 'Free' });
		const locked = await createPage(ws, { projectId: house, title: 'Locked' });
		const above = await createPage(ws, { projectId: house, title: 'Above' });
		const under = await createPage(ws, { projectId: house, title: 'Under', parentId: above });
		await setPageLock(ws, locked, true);
		await setPageLock(ws, under, true);
		const { moved, stayed } = await movePages(ws, [free, locked, above], { projectId: trip });
		expect(moved.map((p) => p.title)).toEqual(['Free']);
		expect(stayed.map((p) => p.title)).toEqual(['Locked', 'Above']);
		expect(titles(trip)).toEqual(['Free']);
		expect(titles(house).sort()).toEqual(['Above', 'Locked', 'Under']);
	});

	it('puts several after what is there, in the order picked, and never one inside itself', async () => {
		const there = await createPage(ws, { projectId: trip, title: 'There' });
		const b = await createPage(ws, { projectId: null, title: 'B' });
		const a = await createPage(ws, { projectId: null, title: 'A' });
		const inside = await createPage(ws, { projectId: null, title: 'Inside', parentId: a });
		await movePages(ws, [b, a], { projectId: trip });
		const tops = () =>
			lib()
				.pages(trip)
				.filter((p) => p.parentId === null)
				.map((p) => p.title);
		expect(tops()).toEqual(['There', 'B', 'A']);
		// Under one of those moved: that one stays out of itself.
		expect(await movePages(ws, [a, b, there], { projectId: null, parentId: inside })).toMatchObject(
			{ moved: [{ title: 'B' }, { title: 'There' }], stayed: [] }
		);
		expect(lib().page(b)).toMatchObject({ projectId: trip, parentId: inside });
	});
});

describe('the trash', () => {
	it('gives a page back with what went with it, those above it and the project it is in', async () => {
		const people = await createPage(ws, { projectId: house, title: 'People' });
		const sam = await createPage(ws, { projectId: house, title: 'Sam', parentId: people });
		await deletePage(ws, people);
		expect(titles(house)).toEqual([]);
		await setProjectDeleted(ws, house, true);
		await restorePage(ws, sam);
		expect(titles(house).sort()).toEqual(['People', 'Sam']);
		expect(lib().project(house)?.deletedAt).toBeNull();
	});

	it('gives an unfiled page back to Unfiled', async () => {
		const id = await createPage(ws, { projectId: null, title: 'Hose' });
		await deletePage(ws, id);
		expect(lib().unfiled()).toEqual([]);
		await restorePage(ws, id);
		expect(titles(null)).toEqual(['Hose']);
	});
});

it('pages whose page above is not on this device show at the top, and are found under none', async () => {
	await engine.mutate(ws, 'page', 'orphan', {
		project_id: house,
		parent_id: 'not-here',
		title: 'Orphan',
		sort_key: 'a0',
		deleted_at: null
	});
	const { treeItems } = await import('../components/notes/pageList');
	const items = treeItems(lib().pages(house), () => true);
	expect(items.map((i) => [i.page.id, i.depth, i.parent])).toEqual([['orphan', 0, null]]);
	// It can be moved and brought back like any other.
	await movePages(ws, ['orphan'], { projectId: trip });
	expect(titles(trip)).toEqual(['Orphan']);
	await deletePage(ws, 'orphan');
	await restorePage(ws, 'orphan');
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
	const fields = (page: string) =>
		lib()
			.pageFields(page)
			.map((f) => `${f.name}=${f.value}`);

	it('give a page their fields, and change none of it afterward', async () => {
		const template = await person();
		const page = await createPage(ws, { projectId: house, title: 'Sam', template });
		expect(fields(page)).toEqual(['Born=', 'Home=']);
		await setFieldValue(ws, pageFieldId(page, 'born'), 'May 4');
		await updateTemplate(ws, template.id, { fields: [{ ...home, name: 'Lives in' }] });
		expect(fields(page)).toEqual(['Born=May 4', 'Home=']);
		const phone = { id: 'phone', name: 'Phone', kind: 'short_text' as const };
		await addFieldToPages(ws, phone, [page]);
		await addFieldToPages(ws, phone, [page]);
		expect(fields(page)).toEqual(['Born=May 4', 'Home=', 'Phone=']);
	});

	it('leave a page what was filled in when it goes by another', async () => {
		const page = await createPage(ws, {
			projectId: null,
			title: 'Sam',
			template: await person()
		});
		await setFieldValue(ws, pageFieldId(page, 'born'), 'May 4');
		await addPageField(ws, page, { name: 'Car', kind: 'short_text' });
		await setPageTemplate(ws, page, null);
		expect(fields(page)).toEqual(['Born=May 4', 'Car=']);
		await engine.undo();
		expect(fields(page)).toEqual(['Born=May 4', 'Home=', 'Car=']);
		await moveField(ws, page, pageFieldId(page, 'home'), -1);
		expect(fields(page)).toEqual(['Home=', 'Born=May 4', 'Car=']);
	});
});

it('two thousand pages are listed in a moment', async () => {
	const rows = Array.from({ length: 2000 }, (_, i) => ({
		entity: 'page' as const,
		id: `p${i}`,
		values: { project_id: house, title: `Page ${i}`, sort_key: 'a0', parent_id: null }
	}));
	await engine.insert(ws, rows);
	const start = performance.now();
	for (let i = 0; i < 10; i++) lib().pages(house);
	expect((performance.now() - start) / 10).toBeLessThan(50);
	expect(lib().pageCount(house)).toBe(2000);
});
