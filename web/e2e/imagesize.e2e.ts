import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { axe } from './axe';
import {
	apiCall,
	newPerson,
	openNote,
	pageAt,
	pngBuffer,
	SIGNED_OUT,
	startThread
} from './helpers';

// Images resized freely: dragged by their handles, given a size in the bar's
// Size field or with the keys, in pages and their comments, and kept in the Markdown as the marker after the image.

/** Someone of their own for each test: uploads are limited for each person. */
async function person(browser: Browser, name: string) {
	return newPerson(() => browser.newContext(SIGNED_OUT), name);
}

/** Uploads a picture to a note's files, and gives its address in the text. */
async function upload(page: Page, ws: string, to: string, name: string) {
	const id = await page.evaluate(
		async ({ to, name, data }) => {
			const form = new FormData();
			const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
			form.append('file', new Blob([bytes], { type: 'image/png' }), name);
			const res = await fetch(`/api/v1${to}/attachments`, { method: 'POST', body: form });
			return (await res.json()).id as string;
		},
		{ to: `/notebooks/${ws}/${to}`, name, data: pngBuffer(80, 50).toString('base64') }
	);
	return `/api/v1/notebooks/${ws}/attachments/${id}/file`;
}

async function seed(page: Page) {
	await page.goto('/');
	const ws: string = (await apiCall(page, 'POST', '/notebooks', { name: `Sizes ${Date.now()}` }))
		.body.id;
	const make = async (entity: string, body: unknown) =>
		(await apiCall(page, 'POST', `/notebooks/${ws}/${entity}`, body)).body.id as string;
	const subnotebook = await make('subnotebooks', { type: 'novel', name: 'Garden' });
	return { ws, subnotebook };
}

const noteBody = (page: Page) => page.getByLabel('Note', { exact: true });
const bar = (page: Page) => page.getByRole('toolbar', { name: 'Formatting' });
const handle = (where: Locator, at: string) => where.locator(`.doc-image-handle[data-at="${at}"]`);

/** How wide the image is, as a percent of the block it sits in. */
const shownPercent = (figure: Locator) =>
	figure.evaluate((el) => {
		let p = el.parentElement!;
		while (getComputedStyle(p).display.startsWith('inline')) p = p.parentElement!;
		const s = getComputedStyle(p);
		const inner = p.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
		return (el.getBoundingClientRect().width / inner) * 100;
	});

/** The width of the block the image sits in. */
const columnWidth = (figure: Locator) =>
	figure.evaluate((el) => {
		let p = el.parentElement!;
		while (getComputedStyle(p).display.startsWith('inline')) p = p.parentElement!;
		const s = getComputedStyle(p);
		return p.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
	});

/**
 * Drags a handle across by dx, in steps; the size shows beside the image
 * part way through, and nothing is written until the pointer lets go.
 */
async function drag(page: Page, figure: Locator, at: string, dx: number) {
	await handle(figure, at).scrollIntoViewIfNeeded();
	const box = (await handle(figure, at).boundingBox())!;
	const x = box.x + box.width / 2;
	const y = box.y + box.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x + dx / 2, y + 3, { steps: 6 });
	await expect(figure.locator('.doc-image-percent')).toBeVisible();
	await expect(figure.locator('.doc-image-percent')).toHaveText(/^\d{2,3}%$/);
	await page.mouse.move(x + dx, y, { steps: 6 });
	await page.mouse.up();
	await expect(figure.locator('.doc-image-percent')).toBeHidden();
}

const sizeOf = async (figure: Locator) => Number(await figure.getAttribute('data-size'));

test('an image is dragged to any size, snaps, undoes in one step, and reaches another tab', async ({
	browser,
	isMobile
}) => {
	const { page, context } = await person(browser, 'Hazel');
	const { ws, subnotebook } = await seed(page);
	const main = await openNote(page, ws, { subnotebook_id: subnotebook });
	const at = pageAt(ws, main);
	const src = await upload(page, ws, `pages/${main}`, 'beds.png');
	await apiCall(page, 'PATCH', `/notebooks/${ws}/pages/${main}`, {
		body: `The beds:\n\n![beds](${src})`
	});
	// Each write of the page, counted from here.
	let pushes = 0;
	page.on('request', (r) => {
		if (r.url().includes('/sync/push')) pushes++;
	});
	await page.goto(at);
	const img = noteBody(page).getByRole('img', { name: 'beds' });
	await expect(img).toBeVisible();
	const figure = noteBody(page).locator('.doc-image');
	await img.click();
	await expect(handle(figure, 'edge')).toBeVisible();
	if (isMobile) {
		// A finger gets the whole touch target.
		const box = (await handle(figure, 'se').boundingBox())!;
		expect(box.width).toBeGreaterThanOrEqual(44);
		expect(box.height).toBeGreaterThanOrEqual(44);
	}

	// Never sized: dragged, it takes a size from what it showed, and stays at the left.
	const column = await columnWidth(figure);
	const before = await shownPercent(figure);
	await drag(page, figure, 'edge', column * 0.1);
	const first = await sizeOf(figure);
	expect(Math.abs(first - (before + 10))).toBeLessThanOrEqual(1.5);
	await expect(figure).not.toHaveAttribute('data-side');
	expect(Math.abs((await shownPercent(figure)) - first)).toBeLessThan(1);
	await expect(handle(figure, 'edge')).toBeVisible();

	// Close to a quick size, it takes it.
	await page.waitForTimeout(700);
	const toHalf = ((50 - first - 1) / 100) * column;
	await drag(page, figure, 'edge', toHalf);
	await expect(figure).toHaveAttribute('data-size', '50');
	await expect
		.poll(async () => (await apiCall(page, 'GET', `/notebooks/${ws}/pages/${main}`)).body.body)
		.toContain(`![beds](${src})<!-- preston:image 50 -->`);

	// Another tab of the same person sees it.
	const other = await context.newPage();
	await other.goto(at);
	await expect(noteBody(other).locator('.doc-image')).toHaveAttribute('data-size', '50');

	// One drag is one step to undo, and one write.
	await page.waitForTimeout(700);
	const sent = pushes;
	await img.click();
	await drag(page, figure, 'se', column * 0.14);
	const dragged = await sizeOf(figure);
	expect(Math.abs(dragged - 64)).toBeLessThanOrEqual(1);
	await expect(noteBody(other).locator('.doc-image')).toHaveAttribute('data-size', String(dragged));
	expect(pushes - sent).toBe(1);
	await page.keyboard.press('ControlOrMeta+z');
	await expect(figure).toHaveAttribute('data-size', '50');
	await expect(noteBody(other).locator('.doc-image')).toHaveAttribute('data-size', '50');
	await other.close();
});

test('a page: a corner drags, the Size field takes any size, and the keys step it', async ({
	browser
}) => {
	const { page } = await person(browser, 'Rowan');
	const { ws, subnotebook } = await seed(page);
	const main = await openNote(page, ws, { subnotebook_id: subnotebook });
	const src = await upload(page, ws, `pages/${main}`, 'plot.png');
	await apiCall(page, 'PATCH', `/notebooks/${ws}/pages/${main}`, {
		body: `The plot:\n\n![plot](${src})<!-- preston:image 40 right -->`
	});
	const figure = noteBody(page).locator('.doc-image');
	await expect(figure).toHaveAttribute('data-size', '40');
	await expect(figure).toHaveAttribute('data-side', 'right');
	const img = noteBody(page).getByRole('img', { name: 'plot' });
	await img.click();
	// On the right, the edge's handle is on its left, and grows it leftward.
	const edge = (await handle(figure, 'edge').boundingBox())!;
	const left = (await figure.boundingBox())!.x;
	expect(Math.abs(edge.x + edge.width / 2 - left)).toBeLessThan(2);
	const column = await columnWidth(figure);
	await drag(page, figure, 'sw', -column * 0.13);
	expect(Math.abs((await sizeOf(figure)) - 53)).toBeLessThanOrEqual(1);
	await expect(figure).toHaveAttribute('data-side', 'right');

	// The Size field: any whole percent. The image's tools pass axe, handles showing.
	await img.click();
	await bar(page).getByRole('button', { name: 'Image size' }).click();
	const field = bar(page).getByLabel('Size in percent');
	await expect(field).toHaveValue('53');
	await expect(handle(figure, 'se')).toBeVisible();
	await axe(page);
	await field.fill('37');
	await bar(page).getByRole('button', { name: 'Set' }).click();
	await expect(figure).toHaveAttribute('data-size', '37');
	await expect
		.poll(
			async () => (await apiCall(page, 'GET', `/notebooks/${ws}/pages/${main}`)).body.body as string
		)
		.toContain(`![plot](${src})<!-- preston:image 37 right -->`);

	// The keys: 5 points bigger, then smaller, while it stays selected.
	await img.click();
	await page.keyboard.press('ControlOrMeta+Shift+Period');
	await expect(figure).toHaveAttribute('data-size', '42');
	await page.keyboard.press('ControlOrMeta+Shift+Period');
	await expect(figure).toHaveAttribute('data-size', '47');
	await page.keyboard.press('ControlOrMeta+Shift+Comma');
	await expect(figure).toHaveAttribute('data-size', '42');
	await expect
		.poll(
			async () => (await apiCall(page, 'GET', `/notebooks/${ws}/pages/${main}`)).body.body as string
		)
		.toContain(`<!-- preston:image 42 right -->`);
});

test("a note's comments: images are resized in the box and shown at that size", async ({
	browser
}) => {
	const { page } = await person(browser, 'Alder');
	const { ws, subnotebook } = await seed(page);
	const main = await openNote(page, ws, { subnotebook_id: subnotebook });
	const noteSrc = await upload(page, ws, `pages/${main}`, 'reeds.png');
	await startThread(page, ws, main, `![reeds](${noteSrc})`);
	await page.getByRole('button', { name: /^Comments on this page/ }).click();
	const article = page.getByRole('article', { name: 'Comments on the note' });
	await expect(article.getByRole('img', { name: 'reeds' })).toBeVisible();
	await article.getByRole('button', { name: 'Edit' }).click();
	const edit = article.getByLabel('Edit comment');
	await edit.getByRole('img', { name: 'reeds' }).click();
	// A comment's image has a size alone: the bar offers only that.
	await expect(bar(page).getByRole('button')).toHaveCount(1);
	await bar(page).getByRole('button', { name: 'Image size' }).click();
	await bar(page).getByRole('button', { name: 'Half' }).click();
	await expect(edit.locator('.doc-image')).toHaveAttribute('data-size', '50');
	await article.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(article.getByRole('img', { name: 'reeds' })).toHaveAttribute(
		'style',
		/^width: 50%;?$/
	);
	await expect
		.poll(
			async () => (await apiCall(page, 'GET', `/notebooks/${ws}/note-comments`)).body.items[0]?.body
		)
		.toBe(`![reeds](${noteSrc})<!-- preston:image 50 -->`);
});
