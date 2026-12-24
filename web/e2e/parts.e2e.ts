// Preston at an address on plain HTTP, as on a home network, where no service worker holds the
// app: what loads later is there once the page has settled, so it opens when the connection has
// gone. What isn't there yet says so, and opens once it can be had.
import {
	apiCall,
	controlled,
	makeNote,
	makeSubnotebook,
	noteAt,
	noteText,
	serverNote
} from './helpers';
import { overPlainHttp } from './ownServer';
import { expect, routed, type Locator, type Page } from './test';

const NEEDS = 'This needs a connection.';
const said = (page: Page) => page.locator('.toast').filter({ hasText: NEEDS });
const press = (page: Page, name: string | RegExp) =>
	page.getByRole('button', { name, exact: true }).filter({ visible: true }).first().click();
const dialog = (name: string) => (page: Page) => page.getByRole('dialog', { name, exact: true });
const heading = (name: string) => (page: Page) => page.getByRole('heading', { name, exact: true });
const fromMenu =
	(button: string, ...items: string[]) =>
	async (page: Page) => {
		await press(page, button);
		for (const name of items)
			await page.getByRole('menuitem', { name }).or(page.locator('.menu').getByText(name)).click();
	};

interface Part {
	open: (page: Page) => Promise<unknown>;
	there: (page: Page) => Locator;
}
/** What opens over a note, that the page does not load by itself soon after it opens. */
const LATER: Record<string, Part> = {
	'a field': {
		open: fromMenu('More for this note', 'Add a field…'),
		there: dialog('Add a field')
	},
	font: { open: fromMenu('More for this note', 'Font and size'), there: dialog('Font and size') },
	history: { open: fromMenu('More for this note', 'History'), there: dialog('History of Pond') },
	'the actions of a subnotebook': {
		open: (page) => press(page, 'More for this subnotebook'),
		there: (page) => page.getByRole('menu', { name: 'Garden, subnotebook actions' })
	}
};
const SOON: Record<string, Part> = {
	drawings: { open: fromMenu('Insert', 'Drawing'), there: dialog('Insert a drawing') },
	'a picture': {
		open: fromMenu('More for this note', 'Add a picture…'),
		there: dialog('Choose a picture')
	},
	'the palette': {
		open: (page) => page.keyboard.press('ControlOrMeta+k'),
		there: dialog('Command palette')
	},
	search: { open: (page) => press(page, 'Search'), there: dialog('Search') },
	'quick note': { open: (page) => press(page, /^Quick note/), there: dialog('Quick note') },
	'a new subnotebook': {
		open: (page) => press(page, 'New subnotebook'),
		there: dialog('New subnotebook')
	}
};

/** A note open in a subnotebook. */
async function openNote(page: Page) {
	const { body } = await apiCall(page, 'GET', '/notebooks');
	const ws = body[0].id as string;
	const { id: subnotebook_id } = await makeSubnotebook(page, ws, { name: 'Garden' });
	const id = await makeNote(page, ws, { subnotebook_id, title: 'Pond', body: 'Clear the weed.' });
	await page.goto(noteAt(ws, id));
	await expect(noteText(page)).toHaveAttribute('contenteditable', 'true');
	return { ws, id };
}
async function openAndClose(page: Page, what: string, { open, there }: Part) {
	await open(page);
	await expect(there(page), what).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(there(page), what).toBeHidden();
}

routed.skip(({ isMobile }) => isMobile, 'its browser is of its own, at one size');

routed('with no connection, what loads later opens all the same', () =>
	overPlainHttp(async ({ page, context }) => {
		await openNote(page);
		await controlled(page);
		await context.setOffline(true);
		for (const [what, part] of Object.entries({ ...SOON, ...LATER }))
			await openAndClose(page, what, part);
		await press(page, 'Comments on this note');
		await press(page, 'Comment on the note');
		await page.getByLabel('Your comment on the note').fill('Which weed?');
		await page.getByRole('button', { name: 'Comment', exact: true }).click();
		await expect(page.getByRole('article', { name: 'Comments on the note' })).toContainText(
			'Which weed?'
		);
		await press(page, 'Templates');
		await expect(heading('Templates')(page)).toBeVisible();
		for (const [link, title] of [
			['Files', 'Notebook Files'],
			['Archive', 'Archive'],
			['Help', 'Help']
		]) {
			await page.getByRole('link', { name: link, exact: true }).first().click();
			await expect(heading(title)(page).first()).toBeVisible();
		}
		await press(page, 'Sign out');
		await expect(page.getByRole('button', { name: 'Sign out anyway' })).toBeVisible();
		await expect(said(page)).toHaveCount(0);
	})
);

routed('a part that is not here says so, and opens once it can be had', () =>
	overPlainHttp(async ({ page, context }) => {
		await page.route('**/_app/parts.json', (r) => r.abort());
		await openNote(page);
		await expect(page.locator('.sync.synced').first()).toBeAttached();
		for (const [what, part] of Object.entries(LATER)) {
			await context.setOffline(true);
			await part.open(page);
			await expect(said(page), what).toHaveCount(1);
			await expect(part.there(page), what).toHaveCount(0);
			await context.setOffline(false);
			await openAndClose(page, what, part);
			await expect(said(page), what).toHaveCount(0, { timeout: 10_000 });
		}
	})
);

routed('what someone wrote is shown when the browser has let go of its styles', () =>
	overPlainHttp(async ({ page, context }) => {
		const { ws, id } = await openNote(page);
		await noteText(page).click();
		await page.keyboard.press('ControlOrMeta+End');
		await page.keyboard.type(' And the duckweed.');
		await expect(page.locator('.sync.synced').first()).toBeAttached();
		await press(page, 'Comments on this note');
		await press(page, 'Comment on the note');
		await page.getByLabel('Your comment on the note').fill('Which weed?');
		await page.getByRole('button', { name: 'Comment', exact: true }).click();
		await expect(page.locator('.sync.synced').first()).toBeAttached();

		// Another page of the app: the modules are here, and none of the styles.
		await page.goto('/archive');
		await controlled(page);
		let refused = 0;
		await page.route('**/*.css', (r) => {
			refused++;
			return r.abort();
		});
		await context.setOffline(true);
		await page.getByRole('link', { name: 'Garden', exact: true }).first().click();
		await page.getByRole('treeitem', { name: 'Pond' }).first().click();
		await expect(noteText(page)).toContainText('Clear the weed. And the duckweed.');
		expect(refused).toBeGreaterThan(0);
		await noteText(page).click();
		await page.keyboard.press('ControlOrMeta+End');
		await page.keyboard.type(' And the reeds.');
		await press(page, /^Comments on this note/);
		await expect(page.getByText('Which weed?')).toBeVisible();
		await page.getByRole('button', { name: 'Markdown', exact: true }).click();
		await expect(page.getByLabel('Note as Markdown')).toHaveValue(/duckweed\. And the reeds\./);
		await page.getByRole('button', { name: 'Markdown', exact: true }).click();
		await press(page, /^Quick note/);
		const quick = page.getByRole('dialog', { name: 'Quick note' });
		await expect(quick.getByRole('textbox', { name: 'Note', exact: true })).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(said(page)).toHaveCount(0);

		// They come by themselves.
		await page.unroute('**/*.css');
		await context.setOffline(false);
		const styles = () => page.evaluate(() => document.styleSheets.length);
		const without = await styles();
		await expect.poll(styles, { timeout: 20_000 }).toBeGreaterThan(without);
		await expect
			.poll(() => serverNote(page, ws, id).then((n) => n.body), { timeout: 20_000 })
			.toContain('And the reeds.');
	})
);

routed('nothing is asked for any more once what asked is gone, nor after signing out', () =>
	overPlainHttp(async ({ page }) => {
		await page.route('**/_app/parts.json', (r) => r.abort());
		await openNote(page);
		// What the app itself loads once it is idle is wanted for as long as it is open.
		await page.waitForLoadState('networkidle');
		await page.waitForTimeout(1500);
		let asked: string[] = [];
		await page.route('**/_app/immutable/**', (r) => {
			asked.push(new URL(r.request().url()).pathname);
			return r.abort();
		});
		await press(page, 'Comments on this note');
		await expect(said(page)).toBeVisible();
		await expect.poll(() => asked.length, { timeout: 10_000 }).toBeGreaterThan(3);
		await press(page, 'Comments on this note');
		// It would be asked for again within eight seconds.
		await page.waitForTimeout(500);
		asked = [];
		await page.waitForTimeout(8500);
		expect(asked).toEqual([]);

		// Styles, which no one part asks for.
		await page.unroute('**/_app/immutable/**');
		await page.route('**/*.css', (r) => {
			asked.push(new URL(r.request().url()).pathname);
			return r.abort();
		});
		await press(page, 'Comments on this note');
		await expect.poll(() => asked.length, { timeout: 10_000 }).toBeGreaterThan(2);
		const those = new Set(asked);
		await press(page, 'Sign out');
		await expect(page).toHaveURL(/\/login/);
		asked = [];
		await page.waitForTimeout(8500);
		expect(asked.filter((path) => those.has(path))).toEqual([]);
	})
);

routed('a page that is not here says so, and is tried again where it is', () =>
	overPlainHttp(async ({ page, context }) => {
		await page.route('**/_app/parts.json', (r) => r.abort());
		await openNote(page);
		await context.setOffline(true);
		await page.getByRole('link', { name: 'Archive', exact: true }).first().click();
		await expect(heading('This page could not be opened')(page)).toBeVisible();
		await expect(page.getByText(`${NEEDS} Your writing is safe.`)).toBeVisible();
		const failed = page.waitForEvent('requestfailed', (r) => r.url().includes('version.json'));
		await press(page, 'Try again');
		await failed;
		await expect(page.getByText(NEEDS)).toBeVisible();
		await context.setOffline(false);
		await press(page, 'Try again');
		await expect(heading('Archive')(page).first()).toBeVisible();
	})
);

routed('an open page asks for no part of its own once the server has a new build', () =>
	overPlainHttp(async ({ page }) => {
		const asked: string[] = [];
		let version = '';
		await page.route('**/_app/parts.json', (r) => {
			version = 'another';
			return r.fulfill({ json: { version, modules: ['/_app/immutable/a.js'], files: [] } });
		});
		// The new build's own answers: its number, and none of the old one's files.
		await page.route('**/_app/version.json', (r) =>
			version ? r.fulfill({ json: { version } }) : r.continue()
		);
		await page.route('**/_app/immutable/**', (r) => {
			if (!version) return r.continue();
			asked.push(r.request().url());
			return r.fulfill({ status: 404, body: '' });
		});
		await openNote(page);
		await expect.poll(() => version, { timeout: 10_000 }).toBe('another');
		await page.waitForTimeout(1000);
		expect(asked).toEqual([]);
		await LATER.history!.open(page);
		await expect(page.locator('.toast')).toContainText('A new version of Preston is ready.');
		await expect(said(page)).toHaveCount(0);
		await expect(noteText(page)).toContainText('Clear the weed.');
	})
);
