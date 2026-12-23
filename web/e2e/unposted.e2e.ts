// A comment being written on something that goes away: the box can't stay, so what was
// written is in Recovered text and the person is told, right then.
import { expect, test, type Page } from './test';
import {
	apiCall,
	makeNote,
	newMember,
	newOwner,
	noteAt,
	noteText,
	SIGNED_OUT,
	startThread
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
