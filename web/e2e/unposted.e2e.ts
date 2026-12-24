// A comment being written, or a drawing made, on something that goes away: it can't stay,
// so it is in Recovered text and the person is told, right then.
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from './test';
import {
	apiCall,
	controlled,
	makeNote,
	newMember,
	newOwner,
	noteAt,
	noteText,
	SIGNED_OUT,
	startThread,
	synced
} from './helpers';

const kept = async (page: Page, words: string) => {
	await expect(
		page.getByRole('alert').filter({ hasText: 'What you wrote is kept in Recovered text.' })
	).toBeVisible();
	await page.goto('/recovered');
	const item = page.getByRole('article').filter({ hasText: words });
	await expect(item).toHaveCount(1);
	await expect(item).toContainText('The harbor');
	await expect(page.getByRole('article')).toHaveCount(1);
};

async function begin(browser: import('@playwright/test').Browser) {
	const { page: owner } = await newOwner(browser, 'Owen');
	const { page, notebook } = await newMember(owner, () => browser.newContext(SIGNED_OUT), 'Ben');
	const id = await makeNote(owner, notebook.id, { title: 'The harbor', body: 'Ships.' });
	return { owner, page, ws: notebook.id, id };
}
async function comments(page: Page, ws: string, id: string) {
	await page.goto(noteAt(ws, id));
	await expect(noteText(page)).toContainText('Ships.');
	const button = page.getByRole('button', { name: /^Comments on this note/ });
	if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
}

test('a comment on a note that is moved out of sight while it is written', async ({ browser }) => {
	const { owner, page, ws, id } = await begin(browser);
	await comments(page, ws, id);
	await page.getByRole('button', { name: 'Comment on the note' }).first().click();
	await expect(page.getByLabel('Your comment on the note')).toBeFocused();
	await page.keyboard.type('A long and careful comment about the harbor');
	const res = await apiCall(owner, 'POST', `/notebooks/${ws}/note-moves`, { note_ids: [id] });
	expect(res.status).toBe(200);
	await expect(noteText(page)).toBeHidden();
	await kept(page, 'A long and careful comment about the harbor');
});

test('a reply in a thread that is deleted while it is written', async ({ browser }) => {
	const { owner, page, ws, id } = await begin(browser);
	const thread = await startThread(owner, ws, id, 'Which harbor?');
	await comments(page, ws, id);
	const card = page.getByRole('article', { name: 'Comments on the note' });
	await card.getByRole('button', { name: 'On the whole note' }).click();
	await card.getByRole('textbox').click();
	await page.keyboard.type('The old one, by the bridge');
	const res = await apiCall(owner, 'DELETE', `/notebooks/${ws}/note-threads/${thread}`);
	expect(res.status).toBeLessThan(300);
	await expect(card).toBeHidden();
	await expect(noteText(page)).toContainText('Ships.');
	await kept(page, 'The old one, by the bridge');
});

test('a drawing made offline on a note that is moved out of sight', async ({
	browser,
	isMobile
}) => {
	test.skip(isMobile, 'drawn with a mouse at the desktop width');
	const { owner, page, ws, id } = await begin(browser);
	await page.goto(noteAt(ws, id));
	await expect(noteText(page)).toContainText('Ships.');
	await synced(page);
	await controlled(page);
	await page.context().setOffline(true);
	await noteText(page).click();
	await page.keyboard.press('Control+End');
	await page.keyboard.press('Enter');
	await page.keyboard.type('/draw');
	await page.getByRole('option', { name: 'Drawing' }).click();
	const picker = page.getByRole('dialog', { name: 'Insert a drawing' });
	await picker.getByRole('button', { name: /Blank/ }).click();
	const editor = page.getByRole('dialog', { name: /^Edit/ });
	const stage = editor.getByRole('application');
	const area = (await stage.boundingBox())!;
	const tools = editor.getByRole('toolbar', { name: 'Tools' });
	for (const [i, words] of ['Pier', 'Bridge', 'Mill'].entries()) {
		await tools.getByRole('button', { name: 'Box' }).click();
		await page.mouse.click(area.x + area.width * (0.25 + i * 0.25), area.y + area.height / 2);
		await stage.getByRole('button', { name: 'Box', exact: true }).dblclick();
		await editor.getByLabel('Words in the shape').fill(words);
		await page.keyboard.press('Enter');
		await expect(stage.getByRole('button', { name: `Box: ${words}` })).toBeVisible();
	}
	await editor.getByRole('button', { name: 'Done' }).click();
	await expect(editor).toBeHidden();
	const res = await apiCall(owner, 'POST', `/notebooks/${ws}/note-moves`, { note_ids: [id] });
	expect(res.status).toBe(200);
	await page.context().setOffline(false);
	await expect(noteText(page)).toBeHidden({ timeout: 20_000 });
	await expect(
		page.getByRole('alert').filter({ hasText: 'kept in Recovered text' }).first()
	).toBeVisible();

	await page.goto('/recovered');
	const item = page.getByRole('article').filter({ hasText: 'Drawing in a note' });
	await expect(item).toHaveCount(1);
	await expect(item.getByRole('group')).toContainText('Pier\nBridge\nMill');
	const picture = item.getByRole('img');
	await expect
		.poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
		.toBeGreaterThan(50);
	expect(await picture.getAttribute('src')).toMatch(/^data:image\/svg\+xml/);
	const saving = page.waitForEvent('download');
	await item.getByRole('button', { name: /^Save the file/ }).click();
	const file = await saving;
	expect(file.suggestedFilename()).toMatch(/\.svg$/);
	const svg = readFileSync((await file.path())!, 'utf8');
	for (const words of ['Pier', 'Bridge', 'Mill']) expect(svg).toContain(words);
	// Nor does the note's own text show a marker that says nothing to anyone.
	await expect(page.getByRole('main')).not.toContainText('preston:drawing');
});
