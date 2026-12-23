// The Markdown folder in the real app, on a real server, with a stand-in for the
// desktop app's side of it (which has its own tests, in desktop/src-tauri): what
// is typed reaches the files, and only those of projects it is on for.
import { expect, test, type Page } from '@playwright/test';
import { TEST_KEY, TestApp } from '../src/lib/markdownFolder/testApp';
import { makeProject, newPerson, SIGNED_OUT } from './helpers';

test.skip(({ isMobile }) => isMobile, 'the desktop app has no phone');

/** Puts the page in a desktop app of its own, for a server the person lets write here. */
async function inApp(page: Page): Promise<TestApp> {
	const app = new TestApp();
	app.local = false;
	app.allowed = null;
	await page.exposeFunction(
		'toApp',
		(
			command: string,
			args: Record<string, unknown>,
			options?: { headers: Record<string, string> }
		) =>
			/^desktop_(folder|page_key)/.test(command)
				? app.internals.invoke(command, args, options)
				: null
	);
	await page.addInitScript((key) => {
		const w = window as unknown as Record<string, unknown>;
		w.__TAURI_INTERNALS__ = {
			invoke: async (command: string, args = {}, options?: object) => {
				const toApp = w.toApp as (c: string, a: object, o?: object) => Promise<unknown>;
				const answer = await toApp(command, args, options);
				if (command === 'desktop_page_key') w.__PRESTON_PAGE_KEY__ = key;
				return answer;
			}
		};
	}, TEST_KEY);
	return app;
}

test('a project’s Markdown folder follows what is typed', async ({ browser }) => {
	const { page, context, library } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Wren');
	const ws = library.id as string;
	const { id } = await makeProject(page, ws, { name: 'Low Water' }, [
		{ title: 'The harbor', body: 'The tide was **out**.' },
		{ title: 'The boat', body: 'The boat had a name.' }
	]);
	const app = await inApp(page);
	await page.goto(`/projects/${id}?ws=${ws}`);
	// Offered once the app has said that it knows of it.
	await expect.poll(() => app.calls).toContain('desktop_folder_list');
	await expect(async () => {
		await page.getByRole('button', { name: 'More for this project' }).click();
		await page.getByRole('menuitem', { name: 'Markdown folder…' }).click({ timeout: 500 });
	}).toPass();
	const dialog = page.getByRole('dialog', { name: 'Markdown folder' });
	const box = dialog.getByRole('checkbox', { name: 'Keep a copy of Low Water on this computer' });
	await expect(box).not.toBeChecked();
	expect(app.of(id).files.size).toBe(0);
	await box.check();
	expect(app.asked).toBe(1);
	const file = (path: string) => app.of(id).files.get(path) ?? '';
	await expect.poll(() => file('Manuscript/01 The harbor.md')).toContain('The tide was **out**.');
	await dialog.getByRole('button', { name: 'Done' }).click();

	await page.getByRole('textbox', { name: 'Low Water' }).getByText('The boat had a name.').click();
	await page.keyboard.press('End');
	await page.keyboard.type(' It was the Petrel.');
	await expect
		.poll(() => file('Manuscript/02 The boat.md'), { timeout: 15_000 })
		.toContain('The boat had a name. It was the Petrel.');

	// A project made here has its folder from the start, and nobody is asked again.
	await page.goto(`/?ws=${ws}`);
	await page.getByRole('button', { name: 'New writing project', exact: true }).first().click();
	const making = page.getByRole('dialog');
	await making
		.getByLabel('Name', { exact: true })
		.or(making.getByLabel('Title', { exact: true }))
		.first()
		.fill('High Ground');
	await page.keyboard.press('Enter');
	await expect
		.poll(() => [...app.projects.values()].map((p) => p.name), { timeout: 15_000 })
		.toContain('High Ground');
	expect(app.asked).toBe(1);
	await context.close();
});

test('an app from before the Markdown folder is asked once, and offers none', async ({
	browser
}) => {
	const { page, context, library } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Old');
	const { id } = await makeProject(page, library.id, { name: 'Low Water' }, [{ title: 'One' }]);
	const app = await inApp(page);
	app.old = true;
	const said: string[] = [];
	page.on('console', (m) => {
		if (/Markdown folder|desktop_folder/.test(m.text())) said.push(m.text());
	});
	page.on('pageerror', (e) => said.push(String(e)));
	await page.goto(`/projects/${id}?ws=${library.id}`);
	await expect.poll(() => app.calls).toEqual(['desktop_page_key']);
	await page.waitForTimeout(5000);
	await page.getByRole('button', { name: 'More for this project' }).click();
	await expect(page.getByRole('menuitem', { name: 'Export…' })).toBeVisible();
	await expect(page.getByRole('menuitem', { name: 'Markdown folder…' })).toHaveCount(0);
	expect(app.calls).toEqual(['desktop_page_key']);
	expect(said).toEqual([]);
	await context.close();
});

// The app's answer, which draws the section, comes after the page is there.
test('a link opens Help at its section on the folder', async ({ browser }) => {
	const { page, context, library } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Wren');
	await makeProject(page, library.id as string, { name: 'Low Water' });
	await inApp(page);
	await page.goto('/help/desktop-app#markdown-folder');
	const heading = page.getByRole('heading', { name: 'A Markdown copy of your projects' });
	await expect(heading).toBeFocused();
	await expect(heading).toBeInViewport();
	await context.close();
});

test('the palette exports the whole library', async ({ browser }) => {
	const { page, context, library } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Lib');
	await makeProject(page, library.id, { name: 'Low Water' }, [{ title: 'One', body: 'Here.' }]);
	await page.goto(`/?ws=${library.id}`);
	await expect(page.getByRole('link', { name: 'Low Water' }).first()).toBeVisible();
	await page.keyboard.press('Control+k');
	await page.getByLabel('Search for a project, section or command').fill('export the library');
	await page.getByRole('option', { name: /^Export the library/ }).click();
	const saving = page.waitForEvent('download');
	await page.getByRole('button', { name: 'Export library' }).click();
	expect((await saving).suggestedFilename()).toMatch(/\.preston\.zip$/);
	await context.close();
});
