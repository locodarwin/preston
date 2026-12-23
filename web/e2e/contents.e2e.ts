import { expect, test, type Page } from '@playwright/test';
import { axe } from './axe';
import {
	apiCall,
	makeProject,
	newPerson,
	seeDetails,
	showDetails,
	SIGNED_OUT,
	synced
} from './helpers';

// A project's contents: parts, chapters and scenes added, named, moved and
// deleted, by the menus, the keys and the mouse.

const tree = (page: Page) => page.getByRole('tree', { name: 'Contents' });
const row = (page: Page, name: string) =>
	tree(page).getByRole('treeitem', { name: new RegExp(`^(\\d+\\. |Part \\w+: )?${name}, `) });
/** Each row's name, without a chapter's or part's number, with how deep it is, in order. */
const shape = (page: Page) =>
	tree(page)
		.getByRole('treeitem')
		.evaluateAll((rows) =>
			rows.map(
				(r) =>
					`${r.getAttribute('aria-level')} ${r.querySelector('.title')?.textContent?.replace(/^(\d+\. |Part \w+: )/, '')}`
			)
		);

/** Someone new with a project of two chapters, the first with two scenes; its page. */
async function open(browser: import('@playwright/test').Browser, name: string) {
	const person = await newPerson(() => browser.newContext(SIGNED_OUT), name);
	await showDetails(person.context);
	const { page, library } = person;
	const { id, sections } = await makeProject(page, library.id, { name: 'Low Water' }, [
		{ title: 'The harbor', kind: 'chapter' },
		{ title: 'The boat', kind: 'chapter' }
	]);
	for (const [i, title] of ['Morning', 'Evening'].entries()) {
		const res = await apiCall(page, 'POST', `/libraries/${library.id}/sections`, {
			project_id: id,
			parent_id: sections[0],
			kind: 'scene',
			title,
			sort_key: `a${i}`
		});
		expect(res.status).toBe(201);
	}
	await page.goto(`/projects/${id}`);
	await expect(row(page, 'The boat')).toBeVisible();
	return { ...person, project: id };
}

test('parts, chapters and scenes are added from the menu, named, and still there after a reload', async ({
	browser
}) => {
	const { page, context } = await open(browser, 'Cleo');
	const add = async (kind: string, name: string) => {
		await page.getByRole('button', { name: 'Add to the contents' }).click();
		await page.getByRole('menuitem', { name: kind, exact: true }).click();
		const field = page.getByLabel(`Title of the ${kind.toLowerCase()}`);
		await expect(field).toBeFocused();
		await field.fill(name);
		await field.press('Enter');
		await expect(row(page, name)).toBeVisible();
	};
	await add('Chapter', 'The storm');
	await add('Scene', 'First light');
	await add('Part', 'Winter');
	// Each goes after the one selected.
	expect(await shape(page)).toEqual([
		'1 The harbor',
		'2 Morning',
		'2 Evening',
		'1 The storm',
		'2 First light',
		'1 Winter',
		'1 The boat'
	]);
	await axe(page);
	await synced(page);
	await page.reload();
	await expect(row(page, 'First light')).toBeVisible();
	expect(await shape(page)).toHaveLength(7);
	await context.close();
});

test('the title and synopsis of the open section save as they are left', async ({ browser }) => {
	const { page, context } = await open(browser, 'Tess');
	await row(page, 'Evening').click();
	await seeDetails(page);
	const title = page.getByLabel('Title', { exact: true });
	await expect(title).toHaveValue('Evening');
	await title.fill('Late evening');
	await title.press('Enter');
	await page.getByLabel('Synopsis').fill('Nobody has seen the boat.');
	await page.getByLabel('Synopsis').blur();
	await synced(page);
	await page.reload();
	await seeDetails(page);
	await expect(title).toHaveValue('Late evening');
	await expect(page.getByLabel('Synopsis')).toHaveValue('Nobody has seen the boat.');
	await context.close();
});

test.describe('with a keyboard and a mouse', () => {
	test.skip(({ isMobile }) => isMobile, 'a phone has the menus, tried in phone.e2e.ts');

	test('the keys walk, fold, add, rename, move and delete', async ({ browser }) => {
		const { page, context } = await open(browser, 'Kay');
		const said = page.locator('[role="status"], [aria-live]');
		await row(page, 'The harbor').focus();
		await page.keyboard.press('ArrowDown');
		await expect(row(page, 'Morning')).toBeFocused();
		await page.keyboard.press('ArrowLeft');
		await expect(row(page, 'The harbor')).toBeFocused();
		await page.keyboard.press('ArrowLeft');
		await expect(row(page, 'The harbor')).toHaveAttribute('aria-expanded', 'false');
		await expect(row(page, 'Morning')).toHaveCount(0);
		await page.keyboard.press('ArrowRight');
		await expect(row(page, 'Morning')).toBeVisible();
		await page.keyboard.press('End');
		await expect(row(page, 'The boat')).toBeFocused();

		// A scene moves down within its chapter, and says so.
		await row(page, 'Morning').focus();
		await page.keyboard.press('Alt+ArrowDown');
		await expect(row(page, 'Morning')).toBeFocused();
		await expect(said.filter({ hasText: 'Moved Morning to 2 of 2 in 1. The harbor' })).toHaveCount(
			1
		);
		expect(await shape(page)).toEqual(['1 The harbor', '2 Evening', '2 Morning', '1 The boat']);

		// Out a level, and back in.
		await page.keyboard.press('Alt+ArrowLeft');
		await expect(row(page, 'Morning')).toHaveAttribute('aria-level', '1');
		await page.keyboard.press('Alt+ArrowRight');
		await expect(row(page, 'Morning')).toHaveAttribute('aria-level', '2');

		await page.keyboard.press('F2');
		await page.keyboard.type('Dawn');
		await page.keyboard.press('Enter');
		await expect(row(page, 'Dawn')).toBeFocused();
		// Escape leaves the name as it was.
		await page.keyboard.press('F2');
		await page.keyboard.type('Never mind');
		await page.keyboard.press('Escape');
		await expect(row(page, 'Dawn')).toBeFocused();

		await page.keyboard.press('a');
		await page.keyboard.type('Noon');
		await page.keyboard.press('Enter');
		await expect(row(page, 'Noon')).toBeFocused();
		expect(await shape(page)).toEqual([
			'1 The harbor',
			'2 Evening',
			'2 Dawn',
			'2 Noon',
			'1 The boat'
		]);

		// Deleting a chapter takes its scenes, and focus goes on to the next row.
		await row(page, 'The harbor').focus();
		await page.keyboard.press('Delete');
		await expect(row(page, 'The boat')).toBeFocused();
		await expect(tree(page).getByRole('treeitem')).toHaveCount(1);
		const toast = page.getByRole('status').filter({ hasText: 'and 3 sections in it' });
		await toast.getByRole('button', { name: 'Undo' }).click();
		await expect(tree(page).getByRole('treeitem')).toHaveCount(5);
		await context.close();
	});

	test('dragging puts a scene into another chapter, and a chapter first', async ({ browser }) => {
		const { page, context } = await open(browser, 'Drew');
		const drag = async (from: string, to: string, at: number) => {
			const a = (await row(page, from).boundingBox())!;
			const b = (await row(page, to).boundingBox())!;
			await page.mouse.move(a.x + 80, a.y + a.height / 2);
			await page.mouse.down();
			await page.mouse.move(b.x + 80, b.y + b.height / 2, { steps: 5 });
			await page.mouse.move(b.x + 80, b.y + b.height * at, { steps: 3 });
			await page.mouse.up();
		};
		await drag('Evening', 'The boat', 0.5);
		await expect
			.poll(() => shape(page))
			.toEqual(['1 The harbor', '2 Morning', '1 The boat', '2 Evening']);
		await drag('The boat', 'The harbor', 0.1);
		await expect
			.poll(() => shape(page))
			.toEqual(['1 The boat', '2 Evening', '1 The harbor', '2 Morning']);
		// Dropping opens nothing.
		await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Morning');
		await context.close();
	});

	test('a deleted chapter comes back from the trash with its scenes', async ({ browser }) => {
		const { page, context, project } = await open(browser, 'Theo');
		await row(page, 'The harbor').focus();
		await page.keyboard.press('Delete');
		await expect(tree(page).getByRole('treeitem')).toHaveCount(1);
		await synced(page);
		await page.goto('/trash');
		const items = page.getByRole('list', { name: 'Deleted items' }).getByRole('listitem');
		await expect(items).toHaveCount(1);
		await expect(items).toContainText('Chapter in Low Water');
		await page.getByRole('button', { name: /^Restore.*The harbor/ }).click();
		await expect(page.getByRole('heading', { name: 'The trash is empty' })).toBeVisible();
		await page.goto(`/projects/${project}`);
		await expect(row(page, 'Evening')).toBeVisible();
		expect(await shape(page)).toEqual(['1 The harbor', '2 Morning', '2 Evening', '1 The boat']);
		await context.close();
	});

	test('the contents fold away, resize, and stay as they were left', async ({ browser }) => {
		const { page, context } = await open(browser, 'Wes');
		const edge = page.getByRole('separator', { name: 'Resize contents' });
		await edge.focus();
		const before = Number(await edge.getAttribute('aria-valuenow'));
		await page.keyboard.press('ArrowRight');
		await expect
			.poll(async () => Number(await edge.getAttribute('aria-valuenow')))
			.toBeGreaterThan(before);
		const wider = await edge.getAttribute('aria-valuenow');
		await page.reload();
		await expect(edge).toHaveAttribute('aria-valuenow', wider!);
		await page.keyboard.press('Control+.');
		await expect(tree(page)).toHaveCount(0);
		await page.reload();
		await expect(page.getByLabel('Title', { exact: true })).toBeVisible();
		await expect(tree(page)).toHaveCount(0);
		await page.getByRole('button', { name: 'Contents', exact: true }).click();
		await expect(tree(page)).toBeVisible();
		await context.close();
	});
});
