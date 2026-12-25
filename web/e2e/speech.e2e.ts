// A voice note is turned into text by a server that the admin set up: by pressing, and by
// itself for who chose that. On a server of the test's own, for that setting is everyone's.
import { axe } from './axe';
import { standInSpeech } from './fixtures/speech';
import { apiCall, controlled, make, noteText, serverNote, synced } from './helpers';
import { OwnServer } from './ownServer';
import { expect, test, type Page } from './test';

test.use({
	launchOptions: {
		args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
	}
});

const TITLE = 'What was said, written down by a machine';

async function record(page: Page) {
	await noteText(page).focus();
	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.press('Enter');
	await page.keyboard.type('/voice');
	await page.keyboard.press('Enter');
	const bar = page.getByRole('group', { name: 'Recording a voice note' });
	await expect(bar.getByRole('timer')).toHaveText(/^0:0[2-9]$/, { timeout: 10_000 });
	await bar.getByRole('button', { name: 'Stop' }).click();
	await expect(bar).toHaveCount(0);
}

test('a voice note is turned into text under its player', async ({ browser }, info) => {
	test.setTimeout(90_000);
	const server = await OwnServer.start(`${info.project.name}-${info.testId}`);
	const said = await standInSpeech();
	try {
		const { page } = await server.setUp(browser);
		const ws = (await apiCall(page, 'POST', '/notebooks', { name: 'House' })).body.id as string;
		const id = await make(page, ws, 'notes', {
			subnotebook_id: null,
			sort_key: 'a0',
			title: 'Diary',
			body: 'Tuesday'
		});
		await page.goto('/settings/admin/voice');
		const speech = page.getByRole('region', { name: 'Voice to text' });
		await speech.getByLabel('Address').fill(said.address);
		await speech.getByLabel('Name of the model').fill('whisper-1');
		await page.getByRole('button', { name: 'Try it' }).click();
		await expect(speech.getByText('It turns speech into text.')).toBeVisible();
		await page.getByRole('button', { name: 'Save' }).click();
		await expect(page.getByText('Saved', { exact: true })).toBeVisible();
		said.sent.length = 0;

		// Not turned on, the player offers nothing.
		await page.goto(`/notes?ws=${ws}&note=${id}`);
		await controlled(page);
		await record(page);
		const player = page.getByRole('region', { name: /^Voice note, / });
		await expect(player.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
		await synced(page);
		const button = player.getByRole('button', { name: 'Turn into text' });
		await expect(button).toHaveCount(0);

		await page.goto('/settings/voice');
		await page.getByText('Send voice notes in House to 127.0.0.1').click();
		await page
			.getByText('Send those in my Unfiled and my private subnotebooks to 127.0.0.1')
			.click();
		await expect(page.getByRole('checkbox', { name: 'Send those in my Unfiled' })).toBeChecked();
		await axe(page);

		// Pressed, the text is under it, folded, and it is the note's.
		said.reply = () => 'Call the dentist. <b>Before</b> Friday.';
		said.pause = 500;
		await page.goto(`/notes?ws=${ws}&note=${id}`);
		await button.click();
		await expect(player).toContainText('Turning it into text');
		await axe(page);
		const section = noteText(page).locator('.fold');
		await expect(section).toContainText(TITLE);
		await expect(page.getByText('Call the dentist.')).toBeHidden();
		await expect(button).toHaveCount(0);
		expect(said.sent).toEqual([expect.stringMatching(/^recording\.(webm|m4a|ogg) with sound$/)]);
		await synced(page);
		expect((await serverNote(page, ws, id)).body).toContain('Call the dentist.');
		await section.getByRole('button').first().click();
		await expect(page.getByText('Call the dentist. <b>Before</b> Friday.')).toBeVisible();
		const { items } = (await apiCall(page, 'GET', `/notebooks/${ws}/notes?q=dentist`)).body;
		expect(items.map((n: { id: string }) => n.id)).toEqual([id]);

		// And by itself, for who turned that on.
		await page.goto('/settings/voice');
		await page.getByText('Turn my voice notes into text by themselves').click();
		await expect
			.poll(async () => (await apiCall(page, 'GET', '/me')).body.preferences.voiceText)
			.toBe(true);
		said.reply = () => 'Buy nails.';
		await page.goto(`/notes?ws=${ws}&note=${id}`);
		await controlled(page);
		await record(page);
		await expect(section).toHaveCount(2, { timeout: 15_000 });
		await synced(page);
		expect((await serverNote(page, ws, id)).body).toContain('Buy nails.');
		expect(said.sent).toHaveLength(2);
	} finally {
		await said.close();
		await server.end();
	}
});
