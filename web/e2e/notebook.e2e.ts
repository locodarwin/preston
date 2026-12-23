import { expect, test, type Page } from '@playwright/test';
import { axe } from './axe';
import { addSubnotebook, apiCall, makeSubnotebook, newPerson, SIGNED_OUT, synced } from './helpers';

// The notebook: making subnotebooks and series, finding them, putting them away
// and bringing them back. Each test is someone new, in a notebook of their own.
// They run on a phone too, except where a test says otherwise.

const main = (page: Page) => page.locator('#main');
const title = (page: Page, name: string) =>
	page.getByRole('heading', { level: 1, name, exact: true });
const toast = (page: Page, text: string) => page.getByRole('status').filter({ hasText: text });

/** Opens the menu on a subnotebook's or series' own page and chooses from it. */
async function choose(page: Page, what: 'subnotebook' | 'series', ...path: string[]) {
	await page.getByRole('button', { name: `More for this ${what}` }).click();
	for (const name of path)
		await page
			.getByRole('menuitem', { name, exact: true })
			.or(page.getByRole('menuitemcheckbox', { name, exact: true }))
			.click();
}

test('the first subnotebook: a type, a new series, a place in the notebook', async ({
	browser,
	isMobile
}) => {
	const { page, context } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Nora');
	await expect(
		page.getByRole('heading', { name: 'Start your first writing subnotebook' })
	).toBeVisible();
	await axe(page);
	await main(page).getByRole('button', { name: 'New writing subnotebook' }).click();

	const dialog = page.getByRole('dialog', { name: 'New writing subnotebook' });
	await expect(dialog.getByLabel('Title')).toBeFocused();
	const create = dialog.getByRole('button', { name: 'Create subnotebook' });
	await expect(create).toBeDisabled();
	await dialog.getByLabel('Title').fill('Low Water');
	await dialog.getByText('Novella', { exact: true }).click();
	await dialog.getByRole('combobox', { name: 'Series' }).selectOption({ label: 'New series…' });
	await expect(dialog.getByLabel('Number in the series')).toHaveValue('1');
	// It cannot be made until the series has a name.
	await expect(create).toBeDisabled();
	await dialog.getByLabel('Series name').fill('Tideland');
	await dialog.getByLabel('Author').fill('N. Okafor');
	await axe(page);
	await create.click();

	// It opens, with somewhere to start writing.
	await expect(title(page, 'Low Water')).toBeVisible();
	await expect(main(page).getByText('Novella', { exact: true })).toBeVisible();
	await expect(page.getByRole('treeitem', { name: /^Chapter One,/ })).toBeVisible();

	// The next in the series is offered as its second, by the same author. The
	// cursor is in the new book's first scene, where N is a letter.
	if (isMobile) await page.keyboard.press('n');
	else
		await page
			.getByRole('navigation', { name: 'Main' })
			.getByRole('button', { name: 'New writing subnotebook' })
			.first()
			.click();
	await dialog.getByLabel('Title').fill('The Salt Road');
	await dialog.getByRole('combobox', { name: 'Series' }).selectOption({ label: 'Tideland' });
	await expect(dialog.getByLabel('Number in the series')).toHaveValue('2');
	await expect(dialog.getByLabel('Author')).toHaveValue('N. Okafor');
	await create.click();
	await expect(title(page, 'The Salt Road')).toBeVisible();

	// The notebook has the series with both in it, and says where to go on.
	await page.goto('/');
	const series = main(page).getByRole('region', { name: 'Tideland' });
	await expect(series.getByRole('link', { name: /Low Water/ })).toBeVisible();
	await expect(series.getByRole('link', { name: /The Salt Road/ })).toBeVisible();
	await expect(series.getByText('Series · 2 books')).toBeVisible();
	// A phone shows the contents first, so nothing has been opened to go on with.
	if (!isMobile) {
		await main(page).getByRole('link', { name: 'Resume writing' }).click();
		await expect(title(page, 'The Salt Road')).toBeVisible();
	}
	await context.close();
});

test('scripts and essays are listed apart, and the notebook shows as covers or a list', async ({
	browser
}) => {
	const { page, context, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Lena');
	await makeSubnotebook(page, notebook.id, { name: 'A Year of Bread', type: 'nonfiction' });
	await makeSubnotebook(page, notebook.id, { name: 'On Fences', type: 'essay', sort_key: 'a1' });
	const books = main(page).getByRole('region', { name: 'Books', exact: true });
	await expect(books.getByRole('link', { name: /A Year of Bread/ })).toBeVisible();
	await expect(books.getByRole('link', { name: 'On Fences' })).toHaveCount(0);
	const scripts = main(page).getByRole('table', { name: 'Scripts and essays' });
	await expect(scripts.getByRole('row', { name: /On Fences/ })).toContainText('Essay');
	await axe(page);

	await page.getByRole('button', { name: 'List', exact: true }).click();
	const list = main(page).getByRole('table', { name: 'Writing subnotebooks' });
	await expect(list.getByRole('row')).toHaveCount(3);
	await axe(page);
	// The device keeps the choice.
	await page.reload();
	await expect(list.getByRole('link', { name: 'A Year of Bread' })).toBeVisible();
	await page.getByRole('button', { name: 'Covers', exact: true }).click();
	await expect(books).toBeVisible();
	await context.close();
});

test("a subnotebook's details change, its status with them", async ({ browser, isMobile }) => {
	const { page, context, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Dora');
	await addSubnotebook(page, 'Working title');
	await choose(page, 'subnotebook', 'Edit details');
	const dialog = page.getByRole('dialog', { name: 'Writing subnotebook details' });
	await dialog.getByLabel('Title', { exact: true }).fill('Windfall');
	await dialog.getByLabel('Subtitle').fill('A novella');
	await dialog.getByRole('combobox', { name: 'Status' }).selectOption({ label: 'Revising' });
	await dialog.getByLabel('Language, as a code').fill('not a language!');
	await dialog.getByRole('button', { name: 'Save' }).click();
	// The code is wrong, so nothing is saved yet.
	await expect(dialog).toBeVisible();
	await dialog.getByLabel('Language, as a code').fill('fr');
	await axe(page);
	await dialog.getByRole('button', { name: 'Save' }).click();
	await expect(title(page, 'Windfall')).toBeVisible();
	// A phone's header has no room for the status.
	if (!isMobile) await expect(main(page).getByText('Revising', { exact: true })).toBeVisible();
	await synced(page);
	const saved = (await apiCall(page, 'GET', `/notebooks/${notebook.id}/subnotebooks`)).body
		.items[0];
	expect(saved).toMatchObject({
		name: 'Windfall',
		subtitle: 'A novella',
		status: 'revising',
		language: 'fr'
	});
	await context.close();
});

test('a series: named, described, filled in order, and trashed without its books', async ({
	browser
}) => {
	const { page, context, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Sara');
	const made = await apiCall(page, 'POST', `/notebooks/${notebook.id}/series`, {
		name: 'Tideland'
	});
	const series = made.body.id as string;
	const inIt = (name: string, n: string, key: string) =>
		makeSubnotebook(page, notebook.id, {
			name,
			series_id: series,
			series_number: n,
			sort_key: key
		});
	await inIt('High Water', '10', 'a0');
	await inIt('Low Water', '2', 'a1');

	await page.goto(`/series/${series}`);
	await expect(title(page, 'Tideland')).toBeVisible();
	// By number, not by letter or by when they were made.
	const books = main(page).locator('.covers a');
	await expect(books).toHaveText([/Low Water/, /High Water/]);
	await axe(page);

	await choose(page, 'series', 'Edit details');
	const dialog = page.getByRole('dialog', { name: 'Edit series' });
	await dialog.getByLabel('Name').fill('The Tideland books');
	await dialog.getByLabel('Description (optional)').fill('Four novels about one harbor.');
	await dialog.getByRole('button', { name: 'Save' }).click();
	await expect(title(page, 'The Tideland books')).toBeVisible();
	await expect(main(page).getByText('Four novels about one harbor.')).toBeVisible();

	await page.getByRole('button', { name: 'New book' }).click();
	const subnotebook = page.getByRole('dialog', { name: 'New writing subnotebook' });
	await expect(subnotebook.getByLabel('Number in the series')).toHaveValue('11');
	await subnotebook.getByRole('button', { name: 'Cancel' }).click();

	await choose(page, 'series', 'Move to the trash');
	await expect(toast(page, 'Its subnotebooks are still in the notebook.')).toBeVisible();
	await expect(page.getByRole('heading', { name: 'This series is in the trash' })).toBeVisible();
	await page.goto('/');
	await expect(
		main(page)
			.getByRole('link', { name: /Low Water/ })
			.first()
	).toBeVisible();
	await expect(main(page).getByRole('region', { name: 'The Tideland books' })).toHaveCount(0);

	// Back from the trash, it has them again.
	await page.goto('/trash');
	await page.getByRole('button', { name: /^Restore.*The Tideland books/ }).click();
	await expect(toast(page, 'Restored The Tideland books')).toBeVisible();
	await page.goto('/');
	await expect(
		main(page)
			.getByRole('region', { name: 'The Tideland books' })
			.getByRole('link', {
				name: /Low Water/
			})
	).toBeVisible();
	await context.close();
});

test('a subnotebook goes to the archive and back', async ({ browser }) => {
	const { page, context } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Arlo');
	await addSubnotebook(page, 'Windfall');
	await choose(page, 'subnotebook', 'Archive');
	await expect(toast(page, 'Archived "Windfall"')).toBeVisible();
	await expect(main(page).getByText('This subnotebook is archived.')).toBeVisible();
	await page.goto('/');
	await expect(main(page).getByRole('link', { name: /Windfall/ })).toHaveCount(0);

	await page.goto('/archive');
	await expect(page.getByRole('list', { name: 'Archived writing subnotebooks' })).toContainText(
		'Windfall'
	);
	await axe(page);
	await page.getByRole('button', { name: /^Move to notebook.*Windfall/ }).click();
	await expect(page.getByRole('heading', { name: 'Nothing is archived' })).toBeVisible();
	await page.goto('/');
	await expect(
		main(page)
			.getByRole('link', { name: /Windfall/ })
			.first()
	).toBeVisible();
	await context.close();
});

test('a subnotebook goes to the trash and back, from the message, its page and the trash', async ({
	browser
}) => {
	const { page, context } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Tove');
	await addSubnotebook(page, 'Low Water');
	const gone = page.getByRole('heading', { name: 'This subnotebook is in the trash' });

	await choose(page, 'subnotebook', 'Move to the trash');
	await toast(page, 'Moved "Low Water" to the trash').getByRole('button', { name: 'Undo' }).click();
	await expect(title(page, 'Low Water')).toBeVisible();

	await choose(page, 'subnotebook', 'Move to the trash');
	await expect(gone).toBeVisible();
	await main(page).getByRole('button', { name: 'Restore' }).click();
	await expect(title(page, 'Low Water')).toBeVisible();

	await choose(page, 'subnotebook', 'Move to the trash');
	await expect(gone).toBeVisible();
	await page.goto('/');
	await expect(
		page.getByRole('heading', { name: 'Start your first writing subnotebook' })
	).toBeVisible();
	await page.goto('/trash');
	// Only the subnotebook is listed, not each section in it.
	const items = page.getByRole('list', { name: 'Deleted items' }).getByRole('listitem');
	await expect(items).toHaveCount(1);
	await axe(page);
	await page.getByRole('button', { name: /^Restore.*Low Water/ }).click();
	await expect(page.getByRole('heading', { name: 'The trash is empty' })).toBeVisible();
	await page.goto('/');
	await main(page)
		.getByRole('link', { name: /Low Water/ })
		.last()
		.click();
	await expect(page.getByRole('treeitem', { name: /^Chapter One,/ })).toBeVisible();
	await context.close();
});

test('an address with nothing at it says so', async ({ browser }) => {
	const { page, context } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ida');
	await page.goto('/subnotebooks/0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b');
	await expect(page.getByRole('heading', { name: 'Subnotebook not found' })).toBeVisible();
	await page.goto('/series/0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b');
	await expect(page.getByRole('heading', { name: 'Series not found' })).toBeVisible();
	await page.goto('/');
	await addSubnotebook(page, 'Here');
	const url = new URL(page.url());
	await page.goto(`${url.pathname}?section=0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b`);
	await expect(page.getByRole('heading', { name: "That section isn't here" })).toBeVisible();
	await context.close();
});
