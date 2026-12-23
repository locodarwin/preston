// axe on every main screen: the pages, the dialogs and menus while they are
// open, toasts, and the sign-in flows. The standard theme runs here in light
// and dark on desktop and phone; the other three characters run on desktop
// below, with someone of their own, since a theme is a preference.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { axe, axeViolations } from './axe';
import {
	addSubnotebook,
	apiCall,
	NOTEBOOK_SETTINGS,
	make,
	makeNote,
	makeSubnotebook,
	newPerson,
	openNote,
	OWNER,
	pngBuffer,
	settingsNotebook,
	SIGNED_OUT
} from './helpers';

type Scheme = 'light' | 'dark';

/** A page that uses every kind of Markdown the editor draws, each heading level among them. */
const MARKDOWN = [
	'# Garden plan',
	'',
	'Text with a [link](https://example.com), `code`, **bold** and *emphasis*.',
	'',
	'## Beds',
	'',
	'- Tomatoes',
	'- Beans',
	'',
	'1. Dig',
	'2. Plant',
	'',
	'### Tools',
	'',
	'> Water in the morning.',
	'',
	'#### Soil',
	'',
	'```',
	'ph 6.5',
	'```',
	'',
	'##### Seeds',
	'',
	'| Bed | Crop |',
	'| --- | --- |',
	'| 1 | Beans |',
	'| 2 | Kale |',
	'',
	'###### Notes',
	'',
	'---',
	'',
	'Done.'
].join('\n');

/** A notebook with something of each kind: a series, books, scripts, sections, pages and files. */
async function fill(page: Page, ws: string) {
	const series = await make(page, ws, 'series', { name: 'Tideland', description: 'Two novels.' });
	const { id: subnotebook, sections } = await makeSubnotebook(
		page,
		ws,
		{ name: 'Low Water', series_id: series, series_number: '1', author_name: 'N. Okafor' },
		[
			{ title: 'The harbor', kind: 'chapter' },
			{
				title: 'The boat',
				body: 'Nobody has seen the boat since morning.',
				synopsis: 'It is gone.'
			},
			{ title: 'Cut', included: false }
		]
	);
	for (const [i, status] of ['planning', 'revising', 'published', 'finished'].entries())
		await makeSubnotebook(page, ws, {
			name: `Book ${i}`,
			status,
			color: ['blue', 'amber', 'pink', 'teal'][i],
			sort_key: `a${i + 1}`
		});
	await makeSubnotebook(page, ws, { name: 'On Fences', type: 'essay', sort_key: 'a6' });
	const archived_at = new Date().toISOString();
	const { id: away } = await makeSubnotebook(page, ws, {
		name: 'Away',
		sort_key: 'a7',
		archived_at
	});
	const gone = await makeSubnotebook(page, ws, { name: 'Gone', sort_key: 'a8' });
	await apiCall(page, 'DELETE', `/notebooks/${ws}/subnotebooks/${gone.id}`);
	return { series, subnotebook, scene: sections[1]!, away };
}

for (const scheme of ['light', 'dark'] as const) {
	test.describe(`${scheme} scheme`, () => {
		test.use({ colorScheme: scheme });

		test.describe('signed out', () => {
			test.use(SIGNED_OUT);

			test('signing in passes axe, before and after the link is sent', async ({ page }) => {
				await page.goto('/login');
				await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
				await axe(page);
				await page.getByLabel('Email').fill('nobody@example.com');
				await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
				const sent = page.getByRole('heading', { name: 'Check your email' });
				await expect(sent).toBeVisible();
				// The form is gone, so focus moves to what replaced it.
				await expect(sent).toBeFocused();
				await axe(page);
			});

			test('setup, an invitation and a sign-in link pass axe', async ({ page }) => {
				await page.goto('/setup');
				await expect(page.getByRole('heading', { name: 'Set up Preston' })).toBeVisible();
				await axe(page);
				await page.goto('/setup?token=not-a-token');
				await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
				await axe(page);
				await page.goto('/invite?token=not-a-token');
				await expect(
					page.getByRole('heading', { name: "This invitation can't be used" })
				).toBeVisible();
				await axe(page);
				await page.goto('/auth/link?token=not-a-token');
				await expect(page.getByRole('heading', { name: 'That link did not work' })).toBeVisible();
				await axe(page);
			});
		});

		test.describe('signed in', () => {
			test.use({ storageState: OWNER });

			for (const path of [
				'/',
				'/archive',
				'/trash',
				'/files',
				'/help',
				'/help/shortcuts',
				'/help/subnotebooks',
				'/api/docs'
			]) {
				test(`${path} passes axe`, async ({ page }) => {
					await page.goto(path);
					await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
					await page.waitForLoadState('networkidle');
					await axe(page);
				});
			}

			test('a filled notebook passes axe: covers, list, series, subnotebook and section', async ({
				browser
			}) => {
				const { page, context, notebook } = await newPerson(
					() => browser.newContext(SIGNED_OUT),
					`Shelf-${scheme}`
				);
				const { series, subnotebook, scene, away } = await fill(page, notebook.id);
				for (const path of [
					'/',
					`/series/${series}`,
					`/subnotebooks/${subnotebook}`,
					`/subnotebooks/${subnotebook}?section=${scene}`,
					`/subnotebooks/${away}`,
					'/archive',
					'/trash'
				]) {
					await page.goto(path);
					await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
					await page.waitForLoadState('networkidle');
					await axe(page);
				}
				await page.goto('/');
				await page.getByRole('button', { name: 'List', exact: true }).click();
				await expect(page.getByRole('table', { name: 'Writing subnotebooks' })).toBeVisible();
				await axe(page);
				await context.close();
			});

			for (const path of [
				'/settings/profile',
				'/settings/appearance',
				'/settings/themes',
				'/settings/preferences',
				'/settings/keyboard',
				'/settings/notifications',
				'/settings/security',
				'/settings/tokens',
				'/settings/admin',
				'/settings/admin/sign-in'
			]) {
				test(`${path} passes axe`, async ({ page }) => {
					await page.goto(path);
					await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
					await page.waitForLoadState('networkidle');
					await axe(page);
				});
			}

			// A test each, as the pages about you have: one could outlast the test's time
			// on a busy phone run.
			for (const p of NOTEBOOK_SETTINGS) {
				test(`a notebook's ${p} settings pass axe`, async ({ page }) => {
					const ws = await settingsNotebook(page);
					await page.goto(`/settings/w/${ws}/${p}`);
					await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
					await page.waitForLoadState('networkidle');
					await axe(page);
				});
			}

			test('a page with every kind of Markdown passes axe', async ({ browser }) => {
				const {
					page: own,
					context,
					notebook
				} = await newPerson(() => browser.newContext(SIGNED_OUT), `Notes-${scheme}`);
				const id = await openNote(own, notebook.id);
				const put = await apiCall(own, 'PATCH', `/notebooks/${notebook.id}/pages/${id}`, {
					body: MARKDOWN
				});
				expect(put.status).toBe(200);
				const page = own.getByLabel('Note', { exact: true });
				await expect(page.locator('h6')).toHaveText('Notes');
				await expect(page.locator('table')).toBeVisible();
				await axe(own);
				await context.close();
			});

			test('the picture cropper passes axe', async ({ page }) => {
				// Nothing is saved: the dialog is canceled.
				await page.goto('/settings/profile');
				await page.getByLabel('Upload picture').setInputFiles({
					name: 'me.png',
					mimeType: 'image/png',
					buffer: pngBuffer(300, 200)
				});
				const dialog = page.getByRole('dialog', { name: 'Crop your picture' });
				await expect(dialog).toBeVisible();
				await expect(dialog.getByRole('application', { name: 'Picture position' })).toBeFocused();
				await axe(page);
				await page.keyboard.press('Escape');
				await expect(dialog).toBeHidden();
			});

			test('the shortcut editor passes axe while recording and with a conflict', async ({
				page
			}) => {
				// Nothing here is saved: a recording and a refused key change nothing.
				await page.goto('/settings/keyboard');
				await page.getByRole('button', { name: 'Add a key for New writing subnotebook' }).click();
				await expect(page.getByLabel('Press the keys for New writing subnotebook')).toBeFocused();
				await axe(page);
				await page.keyboard.press('Control+l');
				// In the list, not the announcer, which may be saying the same.
				await expect(
					page
						.getByRole('list', { name: 'Anywhere' })
						.getByText("Ctrl+L is kept for the browser; Preston can't use it.")
				).toBeVisible();
				await expect(page.getByRole('button', { name: 'Try another key' })).toBeFocused();
				await axe(page);
				await page.getByRole('button', { name: 'Cancel' }).click();
			});

			test('the dialogs and menus pass axe while open', async ({ page, isMobile }) => {
				await page.goto('/');
				await addSubnotebook(page, `Axe menus ${scheme} ${Date.now()}`);
				await page.locator('#main').focus();
				for (const [open, name] of [
					['Control+k', 'Command palette'],
					['n', 'New writing subnotebook'],
					['?', 'Keyboard shortcuts']
				] as const) {
					if (isMobile && open === '?') continue;
					await page.keyboard.press(open);
					await expect(page.getByRole('dialog', { name })).toBeVisible();
					await axe(page);
					await page.keyboard.press('Escape');
					await expect(page.getByRole('dialog', { name })).toBeHidden();
				}
				await page
					.getByRole('button', { name: /^Switch notebook/ })
					.filter({ visible: true })
					.click();
				await expect(page.locator('#notebook-menu')).toBeVisible();
				await axe(page);
				await page.keyboard.press('Escape');
				for (const opener of ['More for this subnotebook', 'Add to the contents']) {
					await page.getByRole('button', { name: opener }).click();
					await expect(page.getByRole('menu')).toBeVisible();
					await axe(page);
					await page.keyboard.press('Escape');
					await expect(page.getByRole('menu')).toHaveCount(0);
				}
			});

			test('toasts pass axe, an error and one with undo', async ({ page }) => {
				await page.goto('/');
				await addSubnotebook(page, `Axe toasts ${scheme} ${Date.now()}`);
				await page.getByRole('button', { name: 'More for this subnotebook' }).click();
				await page.getByRole('menuitem', { name: 'Move to the trash' }).click();
				await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
				await axe(page);
				// A link to a notebook nobody here belongs to explains itself.
				await page.goto('/?ws=00000000-0000-0000-0000-000000000000');
				const error = page.getByRole('alert').filter({ hasText: 'not a member' });
				await expect(error).toBeVisible();
				await axe(page);
			});

			test('the collapsed sidebar passes axe and keeps its names', async ({ page, isMobile }) => {
				test.skip(isMobile, 'phones have no sidebar');
				const subnotebook = `Narrow ${Date.now().toString(36)}`;
				await page.goto('/');
				await addSubnotebook(page, subnotebook);
				const sidebar = page.getByRole('navigation', { name: 'Main' }).filter({ visible: true });
				await sidebar.getByRole('button', { name: 'Collapse sidebar' }).click();
				for (const name of ['Notebook', 'Archive', 'Trash'])
					await expect(sidebar.getByRole('link', { name, exact: true })).toBeVisible();
				for (const name of ['New writing subnotebook', 'Sign out'])
					await expect(sidebar.getByRole('button', { name, exact: true }).first()).toBeVisible();
				// A subnotebook keeps its name for screen readers, shows it on hover,
				// and leaves no squeezed scrap of it beside the icon.
				const link = sidebar.getByRole('link', { name: subnotebook, exact: true });
				await expect(link).toHaveAttribute('title', subnotebook);
				expect((await link.locator('.name').boundingBox())?.width).toBeLessThanOrEqual(1);
				await expect(sidebar.getByRole('button', { name: /^Notifications/ })).toHaveAttribute(
					'title',
					'Notifications'
				);
				await axe(page);
				await sidebar.getByRole('button', { name: 'Expand sidebar' }).click();
			});
		});
	});
}

/** Every main screen, as one person in one theme, in light and dark. */
async function everyScreen(browser: Browser, character: string) {
	const {
		page: own,
		context,
		notebook
	} = await newPerson(() => browser.newContext(SIGNED_OUT), `Theme-${character}`);
	await own.goto('/settings/appearance');
	const names: Record<string, string> = {
		calm: 'Calm',
		playful: 'Playful',
		contrast: 'High contrast'
	};
	await own.getByText(names[character], { exact: true }).click();
	await expect(own.locator('html')).toHaveAttribute('data-theme', character);
	const { series, subnotebook, scene } = await fill(own, notebook.id);
	const url = `/subnotebooks/${subnotebook}`;
	const about = await makeNote(own, notebook.id, {
		title: 'The beds',
		subnotebook_id: subnotebook
	});
	const screens: [string, string][] = [
		['notebook', '/'],
		['series', `/series/${series}`],
		['subnotebook', url],
		['section', `${url}?section=${scene}`],
		['story bible', url + `?tab=bible&note=${about}`],
		['notes', url + '?tab=notes'],
		['subnotebook files', url + '?tab=files'],
		['files', '/files'],
		['archive', '/archive'],
		['trash', '/trash'],
		['settings', '/settings'],
		['preferences', '/settings/preferences'],
		['notifications', '/settings/notifications'],
		['help', '/help'],
		['shortcuts', '/help/shortcuts'],
		['a help topic', '/help/subnotebooks']
	];
	const found: string[] = [];
	for (const scheme of ['light', 'dark'] as Scheme[]) {
		await own.emulateMedia({ colorScheme: scheme });
		for (const [name, path] of screens) {
			await own.goto(path);
			await expect(own.getByRole('heading', { level: 1 }).first()).toBeAttached();
			await expect(own.locator('html')).toHaveAttribute('data-scheme', scheme);
			await own.waitForLoadState('networkidle');
			for (const v of await axeViolations(own)) found.push(`${scheme} ${name}: ${v}`);
		}
		await own.goto(url);
		await expect(own.getByRole('heading', { level: 1 })).toBeVisible();
		for (const [key, name] of [
			['Control+k', 'Command palette'],
			['n', 'New writing subnotebook']
		]) {
			await own.locator('body').press(key);
			await expect(own.getByRole('dialog', { name })).toBeVisible();
			for (const v of await axeViolations(own)) found.push(`${scheme} ${name}: ${v}`);
			await own.keyboard.press('Escape');
			await expect(own.getByRole('dialog', { name })).toBeHidden();
		}
	}
	await context.close();
	return found;
}

test.describe('every theme', () => {
	test.use({ storageState: OWNER });
	test.skip(({ isMobile }) => isMobile, 'phones are checked in the standard theme above');

	for (const character of ['calm', 'playful', 'contrast']) {
		test(`the main screens pass axe in ${character}, light and dark`, async ({ browser }) => {
			test.setTimeout(240_000);
			expect(await everyScreen(browser, character)).toEqual([]);
		});
	}
});

/**
 * The theme editor, which has no Settings heading of its own: on a theme
 * of each built-in, in light and dark, with its color popover and its
 * problems open; and the manager and editor while a custom theme is in
 * use (the visual tests' sample).
 */
async function editorViolations(own: Page, isMobile: boolean, base: string) {
	const names: Record<string, string> = {
		standard: 'Standard',
		calm: 'Calm',
		playful: 'Playful',
		contrast: 'High contrast'
	};
	// The app in that character, editing a theme on it.
	await own.goto('/settings/appearance');
	// The picker's choice, not the theme manager's Start from, which names it too.
	await own
		.getByRole('group', { name: 'Theme', exact: true })
		.getByText(names[base], { exact: true })
		.click();
	await expect(own.locator('html')).toHaveAttribute('data-theme', base);
	await own.goto('/settings/themes');
	await own.getByLabel('Start from').selectOption({ label: names[base] });
	await own.getByRole('button', { name: 'New theme', exact: true }).click();
	await expect(own.getByLabel('Theme name')).toBeVisible();
	const found: string[] = [];
	for (const scheme of ['light', 'dark'] as Scheme[]) {
		await own.emulateMedia({ colorScheme: scheme });
		await expect(own.locator('html')).toHaveAttribute('data-scheme', scheme);
		for (const v of await axeViolations(own)) found.push(`${scheme} editor: ${v}`);
		if (isMobile) await own.getByRole('button', { name: /^Surfaces/ }).click();
		await own.getByRole('button', { name: /^Page:/ }).click();
		await expect(own.getByLabel('Hex', { exact: true })).toBeVisible();
		for (const v of await axeViolations(own)) found.push(`${scheme} color: ${v}`);
		await own.keyboard.press('Escape');
		await expect(own.getByLabel('Hex', { exact: true })).toBeHidden();
		// The contrast chip opens the problems and the goal.
		const chip = own.getByRole('button', { name: /at AA/ });
		await chip.click();
		await expect(own.getByRole('heading', { name: 'Contrast', exact: true })).toBeVisible();
		for (const v of await axeViolations(own)) found.push(`${scheme} problems: ${v}`);
		await chip.click();
	}
	return found;
}

test.describe('the theme editor', () => {
	test.use({ storageState: OWNER });

	for (const base of ['standard', 'calm', 'playful', 'contrast']) {
		test(`passes axe on a ${base} theme, light and dark`, async ({ browser, isMobile }) => {
			test.slow();
			const { page: own, context } = await newPerson(
				() => browser.newContext(SIGNED_OUT),
				`Editor-${base}`
			);
			expect(await editorViolations(own, isMobile, base)).toEqual([]);
			await context.close();
		});
	}

	test('the manager and the editor pass axe with a custom theme in use', async ({ browser }) => {
		test.slow();
		const { page: own, context } = await newPerson(
			() => browser.newContext(SIGNED_OUT),
			'Editor-custom'
		);
		// An id of its own: the desktop and phone runs are two people.
		const fixture = readFileSync(
			new URL('./visual/fixtures/sample.preston-theme.json', import.meta.url),
			'utf8'
		);
		const sample = { ...JSON.parse(fixture), id: randomUUID() };
		expect((await apiCall(own, 'PUT', `/me/themes/${sample.id}`, sample)).status).toBe(200);
		await own.goto('/settings/themes');
		await own
			.getByRole('list', { name: 'Your themes' })
			.getByRole('button', { name: 'Use Harbor' })
			.click();
		await expect(own.locator('html')).toHaveAttribute('data-custom-theme', sample.id);
		const found: string[] = [];
		for (const scheme of ['light', 'dark'] as Scheme[]) {
			await own.emulateMedia({ colorScheme: scheme });
			await own.goto('/settings/themes');
			await expect(own.getByRole('heading', { name: 'Your themes' })).toBeVisible();
			await own.waitForLoadState('networkidle');
			for (const v of await axeViolations(own)) found.push(`${scheme} manager: ${v}`);
			// A theme's More menu.
			await own
				.getByRole('list', { name: 'Your themes' })
				.getByRole('button', { name: 'More for Harbor' })
				.click();
			await expect(own.getByRole('button', { name: 'Export file' })).toBeVisible();
			for (const v of await axeViolations(own)) found.push(`${scheme} theme menu: ${v}`);
			await own.keyboard.press('Escape');
			await expect(own.getByRole('button', { name: 'Export file' })).toBeHidden();
			// The import's dry run, from the fixture as a file.
			await own.locator('#theme-file').setInputFiles({
				name: 'sample.preston-theme.json',
				mimeType: 'application/json',
				buffer: Buffer.from(fixture)
			});
			const dry = own.getByRole('dialog', { name: /^Import Harbor/ });
			await expect(dry).toBeVisible();
			for (const v of await axeViolations(own)) found.push(`${scheme} import: ${v}`);
			await dry.getByRole('button', { name: 'Cancel' }).click();
			await expect(dry).toBeHidden();
			await own.goto(`/settings/themes/${sample.id}`);
			await expect(own.getByLabel('Theme name')).toHaveValue('Harbor');
			for (const v of await axeViolations(own)) found.push(`${scheme} editor: ${v}`);
			// The preview of the whole app, and a search across the parts.
			await own.getByText('Whole app', { exact: true }).click();
			await own.getByLabel('Find a setting').fill('heading');
			await expect(own.getByRole('button', { name: /^Heading 1:/ })).toBeVisible();
			for (const v of await axeViolations(own)) found.push(`${scheme} whole app, search: ${v}`);
			await own.getByLabel('Find a setting').fill('');
			await own.goto('/settings/appearance');
			// The picker's choice, not Your themes or the manager's Start from,
			// which name it too.
			await expect(
				own.getByRole('group', { name: 'Theme', exact: true }).getByText('Harbor', { exact: true })
			).toBeVisible();
			for (const v of await axeViolations(own)) found.push(`${scheme} appearance: ${v}`);
		}
		expect(found).toEqual([]);
		await context.close();
	});
});
