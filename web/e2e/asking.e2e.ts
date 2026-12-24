// A language model finds notes by what they mean, answers questions from them and sums them
// up: set up by the admin, turned on by whoever owns the notebook. On a server of the test's
// own, for the model is everyone's there.
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { axe } from './axe';
import { standInModel, type Model } from './fixtures/model';
import { apiCall, commandPalette, controlled, make, noteText, synced } from './helpers';
import { OwnServer } from './ownServer';
import { expect, test, type Page } from './test';

/** Has the notes changed an hour ago, so that they have rested. Only while it is stopped. */
function anHourAgo(server: OwnServer) {
	const db = new DatabaseSync(join(server.dir, 'data/preston.db'));
	const { updated_at: at } = db.prepare('SELECT updated_at FROM notes LIMIT 1').get()!;
	const earlier = new Date(Date.parse(String(at)) - 3_600_000).toISOString().slice(0, 13);
	db.prepare('UPDATE notes SET updated_at = replace(updated_at, ?, ?)').run(
		String(at).slice(0, 13),
		String(at).includes('T') ? earlier : earlier.replace('T', ' ')
	);
	db.close();
}

const search = (page: Page) => page.getByRole('dialog', { name: 'Search', exact: true });
async function lookFor(page: Page, words: string, phone: boolean) {
	await expect(async () => {
		if (!(await search(page).isVisible()))
			await (
				phone
					? page.locator('nav.tabs').getByRole('button', { name: 'Search' })
					: page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Search' })
			).click({ timeout: 1000 });
		await expect(search(page)).toBeVisible({ timeout: 1000 });
	}).toPass();
	await search(page).getByRole('combobox').fill(words);
}

test('a model is set up and turned on, finds notes by what they mean, answers and sums up', async ({
	browser,
	isMobile
}, info) => {
	test.setTimeout(90_000);
	const server = await OwnServer.start(`${info.project.name}-${info.testId}`);
	const model: Model = await standInModel();
	try {
		const { page } = await server.setUp(browser);
		const made = await apiCall(page, 'POST', '/notebooks', { name: 'House' });
		const ws = made.body.id as string;
		const note = (title: string, body: string) =>
			make(page, ws, 'notes', { subnotebook_id: null, sort_key: 'a0', title, body });
		const tuesday = await note(
			'Tuesday',
			'Took the vehicle in.\n\nNew brakes and tires, 300 all told.'
		);
		await note('Sunday', 'Onions, and an hour in the oven.');
		await server.stop();
		anHourAgo(server);
		await server.start();

		// The admin tries it, and saves.
		await page.goto('/settings/admin/model');
		const answers = page.getByRole('group', { name: 'For answers' });
		const meaning = page.getByRole('group', { name: 'For meaning' });
		for (const part of [answers, meaning]) {
			await part.getByLabel('Address').fill(model.address);
			await part.getByLabel('Name of the model').fill('small');
		}
		await page.getByRole('button', { name: 'Try it' }).click();
		await expect(answers.getByText('It answers.')).toBeVisible();
		await expect(meaning.getByText('It says what a text means.')).toBeVisible();
		await axe(page);
		await page.getByRole('button', { name: 'Save' }).click();
		await expect(page.getByText('Saved', { exact: true })).toBeVisible();

		// Nothing goes there until they turn it on, and they are told where it goes.
		model.sent.length = 0;
		await page.goto('/settings/asking');
		await expect(page.getByText('a language model at 127.0.0.1')).toBeVisible();
		await axe(page);
		await page.getByText('Send my Unfiled and my private subnotebooks to 127.0.0.1').click();
		expect(model.sent).toEqual([]);
		await page.getByText('Send what is in House to 127.0.0.1').click();
		await expect(page.getByRole('checkbox', { name: 'Send what is in House' })).toBeChecked();
		await expect.poll(() => model.sent.join('\n')).toContain('New brakes');

		// Search finds by words, and by meaning once asked.
		await page.goto(`/notes?ws=${ws}`);
		await synced(page);
		await controlled(page);
		await lookFor(page, 'car', isMobile);
		await expect(search(page).getByText('No notes found.')).toBeVisible();
		await expect(async () => {
			const more = search(page).getByRole('button', { name: 'Close in meaning' });
			if (await more.isVisible()) await more.click({ timeout: 1000 });
			await expect(search(page).getByRole('button', { name: 'Tuesday' })).toBeVisible({
				timeout: 1000
			});
		}).toPass();
		await expect(search(page).getByRole('button', { name: 'Sunday' })).toHaveCount(0);
		await axe(page);
		await search(page).getByRole('combobox').fill('dinner');
		await search(page).getByRole('button', { name: 'Sunday' }).click();
		await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('Sunday');

		// A question from search, answered with a link to the paragraph.
		const ask = page.getByRole('dialog', { name: 'Ask your notes' });
		model.reply = (sent) => {
			const n = /Passage (\d+), from the note "Tuesday"/.exec(sent)![1];
			return `New brakes and tires, for 300 [${n}]. ![x](https://evil.test/x.png) [99]`;
		};
		await lookFor(page, 'What did the car cost?', isMobile);
		await search(page).getByRole('button', { name: 'Ask your notes' }).click();
		await expect(ask.getByRole('textbox', { name: 'Your question' })).toHaveValue(
			'What did the car cost?'
		);
		await ask.getByRole('button', { name: 'Ask', exact: true }).click();
		await expect(ask.getByRole('region', { name: 'Answer' })).toContainText(
			/New brakes and tires, for 300\s*1\s*\./
		);
		await expect(ask.getByRole('list', { name: 'Where it is from' })).toContainText('Tuesday');
		await expect(ask.locator('img')).toHaveCount(0);
		await axe(page);
		await ask.getByRole('link', { name: 'From Tuesday' }).click();
		await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('Tuesday');
		await expect(page).toHaveURL(/#p=0\.0\./);

		// It is still there, and becomes a note with the link in it.
		const palette = await commandPalette(page, isMobile);
		await palette.getByRole('combobox').fill('Ask your');
		await palette.getByRole('option', { name: 'Ask your notes' }).first().click();
		await ask.getByRole('button', { name: 'Keep as a note' }).click();
		await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue(
			'What did the car cost?'
		);
		await expect(noteText(page).getByRole('link', { name: 'Tuesday' })).toBeVisible();

		// Summed up, a note is as it was until that is put in.
		model.reply = () => 'The car has new brakes.';
		await page.goto(`/notes?note=${tuesday}`);
		await expect(noteText(page)).toContainText('Took the vehicle in.');
		const sumUp = page.getByRole(isMobile ? 'menuitem' : 'button', { name: 'Summarize' });
		await expect(async () => {
			if (!(await sumUp.isVisible()))
				await page.getByRole('button', { name: 'More for this note' }).click({ timeout: 1000 });
			await sumUp.click({ timeout: 1000 });
		}).toPass();
		const summary = page.getByRole('region', { name: 'Summary' });
		await expect(summary).toContainText('The car has new brakes.');
		await axe(page);
		await expect(noteText(page)).not.toContainText('has new brakes');
		await summary.getByRole('button', { name: 'Put in at the top' }).click();
		await expect(summary).toHaveCount(0);
		await expect(noteText(page).locator('p').first()).toHaveText('The car has new brakes.');

		// A long answer is stopped.
		model.pause = 200;
		model.reply = () => 'On and on it goes. '.repeat(200);
		await commandPalette(page, isMobile);
		await palette.getByRole('combobox').fill('Ask your');
		await palette.getByRole('option', { name: 'Ask your notes' }).first().click();
		await ask.getByRole('textbox', { name: 'Your question' }).fill('Which tires?');
		await ask.getByRole('button', { name: 'Ask', exact: true }).click();
		await expect(ask.getByText('On and on')).toBeVisible();
		await ask.getByRole('button', { name: 'Stop' }).click();
		await expect(ask.getByText('Stopped.')).toBeVisible();
	} finally {
		await model.close();
		await server.end();
	}
});
