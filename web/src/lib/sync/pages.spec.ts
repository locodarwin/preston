import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pageAddress, pageHref, spaceName, whereIs, usedIn } from '../pages';
import { linkChoices } from '../docs/mentions';
import { createProject, createSeries, setSeriesDeleted, updateProject } from './data';
import { engine } from './engine.svelte';
import {
	addFieldToPages,
	addPageField,
	cleanNames,
	createPage,
	createTemplate,
	deletePage,
	emptySpace,
	moveField,
	moveIntoSeries,
	movePage,
	restorePage,
	setAliases,
	setFieldValue,
	setPageTemplate,
	setSpaceDeleted,
	updateTemplate,
	useBible
} from './pages';
import {
	bibleOf,
	neededBy,
	pageFieldId,
	placeOf,
	spaceId,
	spacesShown,
	usersOf,
	type Owner
} from './spaces';

// A sample library keeps edits in memory, so the engine runs without a
// database or a server: what is tested is what a device shows by itself.
let ws = '';
const lib = () => engine.replica(ws)!;
let book = '';
let series = '';
const project = (id: string): Owner => ({ kind: 'project', id });
const inSeries = (id: string): Owner => ({ kind: 'series', id });
const story = () => placeOf(project(book), 'bible');
const world = () => placeOf(inSeries(series), 'bible');
const titles = (space: string) =>
	lib()
		.pages(space)
		.map((p) => p.title);
const shown = (owner: Owner, kind: 'bible' | 'notes' = 'bible') =>
	spacesShown(lib(), owner, kind).map((s) => `${s.how}: ${spaceName(lib(), s)}`);

/** What a book in a series shows. */
const BOTH = ['own: Project compendium', 'series: Series compendium'];

beforeEach(async () => {
	ws = `pages-${Math.random()}`;
	engine.sample(ws, []);
	book = await createProject(ws, { name: 'Low Water', type: 'novel' });
	series = await createSeries(ws, 'The Cold Coast');
});
afterEach(() => engine.dropSample(ws));

describe('a bible', () => {
	it('is made by the first page in it, and one undo leaves no page', async () => {
		expect(lib().space(story().id)).toBeUndefined();
		const id = await createPage(ws, story(), { title: ' Harrow ' });
		expect(lib().space(story().id)).toMatchObject({
			kind: 'bible',
			projectId: book,
			seriesId: null
		});
		expect(lib().page(id)).toMatchObject({ title: 'Harrow', parentId: null, templateId: null });
		await engine.undo();
		expect(titles(story().id)).toEqual([]);
	});

	it('of a book in a series is its own, then the one the series shares', async () => {
		expect(shown(project(book))).toEqual(['own: Project compendium']);
		expect(shown(project(book), 'notes')).toEqual(['own: Notes']);
		await updateProject(ws, book, { seriesId: series });
		expect(shown(project(book))).toEqual(BOTH);
		expect(shown(project(book), 'notes')).toEqual(['own: Notes', 'series: Series notes']);
		// One made while writing goes in the series'.
		expect(bibleOf(lib(), book).id).toBe(world().id);
		// A series in the trash is no series.
		await setSeriesDeleted(ws, series, true);
		expect(shown(project(book))).toEqual(['own: Project compendium']);
	});

	it('moved into the series shows there at once, with what comes to the old one later', async () => {
		const id = await createPage(ws, story(), { title: 'Harrow' });
		await updateProject(ws, book, { seriesId: series });
		await createPage(ws, world(), { title: 'Bell law' });
		await moveIntoSeries(ws, book, 'bible');
		expect(titles(world().id).sort()).toEqual(['Bell law', 'Harrow']);
		// Its own is not shown while its pages wait for the server to move them.
		expect(shown(project(book))).toEqual(['series: Series compendium']);
		expect(pageAddress(lib(), id)).toBe(`/series/${series}?tab=bible&page=${id}`);
		expect(pageAddress(lib(), id, project(book))).toBe(`/projects/${book}?tab=bible&page=${id}`);
		// From a device that had not heard.
		await engine.mutate(ws, 'page', 'late', {
			space_id: story().id,
			parent_id: null,
			title: 'Late',
			body: '',
			sort_key: 'z',
			deleted_at: null
		});
		expect(titles(world().id)).toContain('Late');
		// With the series' bible in the trash, its pages wait where they were.
		await setSpaceDeleted(ws, world().id, true);
		expect(titles(story().id)).toContain('Harrow');
	});

	it('starts afresh in a book whose pages all went to its series', async () => {
		const id = await createPage(ws, story(), { title: 'Harrow' });
		await updateProject(ws, book, { seriesId: series });
		await moveIntoSeries(ws, book, 'bible');
		// As the server answers.
		await engine.mutate(ws, 'page', id, { space_id: world().id });
		expect(shown(project(book))).toEqual(BOTH);
		await createPage(ws, story(), { title: 'Only here' });
		expect(titles(story().id)).toEqual(['Only here']);
		expect(titles(world().id)).toEqual(['Harrow']);
		// And one moved back by name.
		await moveIntoSeries(ws, book, 'bible');
		for (const p of lib().pages(world().id))
			await engine.mutate(ws, 'page', p.id, { space_id: world().id });
		await movePage(ws, id, { space: story(), parentId: null, before: null, after: null });
		expect(titles(story().id)).toEqual(['Harrow']);
		expect(titles(world().id)).toEqual(['Only here']);
	});

	it('says who uses it', async () => {
		const said = (owner: Owner) => spacesShown(lib(), owner, 'bible').map((s) => usedIn(lib(), s));
		expect(said(project(book))).toEqual(['Only in Low Water']);
		await updateProject(ws, book, { seriesId: series });
		expect(said(project(book))).toEqual(['Only in Low Water', 'Shared by every book']);
		for (const name of ['High Ground', 'The Long Ebb'])
			await createProject(ws, { name, type: 'novel', seriesId: series });
		expect(said(inSeries(series))).toEqual(['Shared by all 3 books']);
		const novella = await createProject(ws, { name: "Tove's Winter", type: 'novella' });
		await useBible(ws, story(), project(novella), true);
		expect(said(project(book))[0]).toBe("Shared with Tove's Winter");
		expect(said(project(novella))).toEqual(["Only in Tove's Winter", 'Used here too']);
	});

	it('is shown once by whoever uses it, however they come to it', async () => {
		const novella = await createProject(ws, { name: "Tove's Winter", type: 'novella' });
		await createPage(ws, world(), { title: 'Bell law' });
		await useBible(ws, world(), project(novella), true);
		expect(shown(project(novella))).toEqual([
			'own: Project compendium',
			'linked: The Cold Coast: Series compendium'
		]);
		expect(usersOf(lib(), world().id).map((u) => u.owner.id)).toEqual([novella]);
		await updateProject(ws, novella, { seriesId: series });
		expect(shown(project(novella))).toEqual(BOTH);
		await updateProject(ws, novella, { seriesId: null });
		await useBible(ws, world(), project(novella), false);
		expect(shown(project(novella))).toEqual(['own: Project compendium']);
		// Taking it up again is the same link.
		await useBible(ws, world(), project(novella), true);
		expect(usersOf(lib(), world().id)).toHaveLength(1);
	});

	it('used by a series is used by every book in it', async () => {
		const other = await createSeries(ws, 'The Warden Papers');
		const second = await createProject(ws, { name: 'Letters', type: 'novel', seriesId: other });
		await useBible(ws, world(), inSeries(other), true);
		expect(shown(project(second))).toEqual([
			'own: Project compendium',
			'series: Series compendium',
			'linked: The Cold Coast: Series compendium'
		]);
	});
});

describe('a bible in the trash that others use', () => {
	it('is let go by deleting its pages, which a restore brings back with it', async () => {
		const early = await createPage(ws, story(), { title: 'Cut' });
		await deletePage(ws, early);
		const people = await createPage(ws, story(), { title: 'People' });
		const maren = await createPage(ws, story(), { title: 'Maren', parentId: people });
		await engine.mutate(ws, 'page', maren, { locked_by: 'someone' });
		const novella = await createProject(ws, { name: "Tove's Winter", type: 'novella' });
		await useBible(ws, story(), project(novella), true);
		// Nothing is deleted from a bible that is not in the trash.
		await emptySpace(ws, story().id);
		expect(titles(story().id).sort()).toEqual(['Maren', 'People']);

		await new Promise((done) => setTimeout(done, 5));
		await setSpaceDeleted(ws, story().id, true);
		expect(neededBy(lib(), story())).toEqual({ books: 1, series: 0 });
		await emptySpace(ws, story().id);
		expect(titles(story().id)).toEqual([]);
		expect(Date.parse(lib().page(maren)!.deletedAt!)).toBeGreaterThan(
			Date.parse(lib().space(story().id)!.deletedAt!)
		);
		await engine.undo();
		expect(titles(story().id).sort()).toEqual(['Maren', 'People']);
		expect(lib().page(maren)!.lockedBy).toBe('someone');

		await emptySpace(ws, story().id);
		await setSpaceDeleted(ws, story().id, false);
		// Not the page that was deleted before the bible was.
		expect(titles(story().id).sort()).toEqual(['Maren', 'People']);
	});

	it('is needed by the books of its series, and by a series that uses it', async () => {
		await updateProject(ws, book, { seriesId: series });
		const novella = await createProject(ws, { name: "Tove's Winter", type: 'novella' });
		await createPage(ws, world(), { title: 'Bell law' });
		await useBible(ws, world(), project(novella), true);
		await useBible(ws, world(), inSeries(await createSeries(ws, 'The Warden Papers')), true);
		expect(neededBy(lib(), world())).toEqual({ books: 2, series: 1 });
	});
});

describe('pages', () => {
	it('move to another space with all that is under them, and an undo puts them back', async () => {
		const people = await createPage(ws, story(), { title: 'People' });
		const maren = await createPage(ws, story(), { title: 'Maren', parentId: people });
		await createPage(ws, story(), { title: 'Her knife', parentId: maren });
		await createPage(ws, story(), { title: 'Places' });
		const to = { space: world(), parentId: null, before: null, after: null };
		await movePage(ws, people, to);
		expect(titles(world().id).sort()).toEqual(['Her knife', 'Maren', 'People']);
		expect(titles(story().id)).toEqual(['Places']);
		expect(lib().page(maren)?.parentId).toBe(people);
		await engine.undo();
		expect(titles(story().id)).toHaveLength(4);
		expect(titles(world().id)).toEqual([]);
	});

	it('come back from the trash with what went with them and the bible they are in', async () => {
		const people = await createPage(ws, story(), { title: 'People' });
		const maren = await createPage(ws, story(), { title: 'Maren', parentId: people });
		await deletePage(ws, people);
		expect(titles(story().id)).toEqual([]);
		await setSpaceDeleted(ws, story().id, true);
		await restorePage(ws, maren);
		expect(titles(story().id).sort()).toEqual(['Maren', 'People']);
		expect(lib().space(story().id)?.deletedAt).toBeNull();
	});

	it('have an address that says nothing of where they are, and are found by other names', async () => {
		const id = await createPage(ws, story(), { title: 'Maren Voss' });
		await setAliases(ws, id, ['the Warden']);
		expect(pageHref({ id })).toBe(`/pages?page=${id}`);
		expect(whereIs(lib(), lib().page(id)!)).toBe('Low Water, Project compendium');
		expect(linkChoices(lib(), 'ward', 'page')).toMatchObject([
			{ id, title: 'Maren Voss', href: `/pages?page=${id}` }
		]);
		expect(linkChoices(lib(), 'ward', 'page', id)).toEqual([]);
	});

	it('take names the server will: one line, each once, none empty', () => {
		expect(cleanNames([' Mar ', 'Mar', '', 'the\nWarden', 'x'.repeat(300)])).toEqual([
			'Mar',
			'the Warden',
			'x'.repeat(200)
		]);
	});
});

describe('templates', () => {
	const born = { id: 'born', name: 'Born', kind: 'date' as const };
	const home = { id: 'home', name: 'Home', kind: 'link' as const };
	async function character() {
		const id = await createTemplate(ws, 'Character');
		await updateTemplate(ws, id, { fields: [born, home], body: '## Voice' });
		return lib().template(id)!;
	}
	const fields = (page: string) =>
		lib()
			.pageFields(page)
			.map((f) => `${f.name}=${f.value}`);

	it('give a page their fields, and change none of it afterward', async () => {
		const template = await character();
		const page = await createPage(ws, story(), { title: 'Maren', template });
		expect(fields(page)).toEqual(['Born=', 'Home=']);
		await setFieldValue(ws, pageFieldId(page, 'born'), '14 Thaw');
		await updateTemplate(ws, template.id, { fields: [{ ...home, name: 'Lives in' }] });
		expect(fields(page)).toEqual(['Born=14 Thaw', 'Home=']);
		const pov = { id: 'pov', name: 'POV', kind: 'short_text' as const };
		await addFieldToPages(ws, pov, [page]);
		await addFieldToPages(ws, pov, [page]);
		expect(fields(page)).toEqual(['Born=14 Thaw', 'Home=', 'POV=']);
	});

	it('leave a page what was filled in when it goes by another', async () => {
		const page = await createPage(ws, story(), { title: 'Maren', template: await character() });
		await setFieldValue(ws, pageFieldId(page, 'born'), '14 Thaw');
		await addPageField(ws, page, { name: 'Ship', kind: 'short_text' });
		await setPageTemplate(ws, page, null);
		expect(fields(page)).toEqual(['Born=14 Thaw', 'Ship=']);
		await engine.undo();
		expect(fields(page)).toEqual(['Born=14 Thaw', 'Home=', 'Ship=']);
		await moveField(ws, page, pageFieldId(page, 'home'), -1);
		expect(fields(page)).toEqual(['Home=', 'Born=14 Thaw', 'Ship=']);
	});
});

it('two thousand pages are listed in a moment', async () => {
	const rows = Array.from({ length: 2000 }, (_, i) => ({
		entity: 'page' as const,
		id: `p${i}`,
		values: {
			space_id: spaceId(book, 'bible'),
			title: `Page ${i}`,
			sort_key: 'a0',
			parent_id: null
		}
	}));
	await engine.insert(ws, rows);
	const start = performance.now();
	for (let i = 0; i < 10; i++) lib().pages(story().id);
	expect((performance.now() - start) / 10).toBeLessThan(50);
	expect(lib().pageCount(story().id)).toBe(2000);
});
