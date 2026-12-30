// Voice notes, with the microphone that the browser makes up: recorded in a note and in
// Quick note, kept through a closed page with no connection, and played.
import { expect, test, type Page } from './test';
import { apiCall, controlled, noteText, serverNote, SIGNED_OUT, synced } from './helpers';
import { files, pasteFiles, two } from './pictures';

test.use({
	...SIGNED_OUT,
	launchOptions: {
		args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
	}
});

const bar = (page: Page) => page.getByRole('group', { name: 'Recording a voice note' });
const player = (page: Page) => page.getByRole('region', { name: /^Voice note, / });
async function begin(page: Page) {
	await noteText(page).focus();
	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.press('Enter');
	await page.keyboard.type('/voice');
	await page.keyboard.press('Enter');
	await expect(bar(page)).toContainText('of 60 minutes');
	await expect(player(page).last()).toContainText('Being recorded');
}
const seconds = (page: Page, n: number) =>
	expect(bar(page).getByRole('timer')).toHaveText(new RegExp(`^0:0[${n}-9]$`), { timeout: 10_000 });

test('a voice note is recorded, kept as a file of the note, and played', async ({ browser }) => {
	const { ada, owen, id, at, ws } = await two(browser);
	await begin(ada);
	await seconds(ada, 3);
	await bar(ada).getByRole('button', { name: 'Stop' }).click();
	await expect(bar(ada)).toHaveCount(0);
	await expect
		.poll(() => files(owen, ws))
		.toEqual([expect.stringMatching(/^Voice note .*\.webm$/)]);
	await synced(ada);
	expect((await serverNote(owen, ws, id)).body).toMatch(
		/\[Voice note, [^\]]+\]\(\/api\/v1\/notebooks\/[^ ]+\/file "Audio"\)/
	);

	// Someone else hears it: its length is known, and one can go to a place in it.
	await owen.goto(at);
	const place = player(owen).getByRole('slider');
	await expect(place).toHaveAttribute('aria-valuetext', /^0:00 of 0:0[2-9]$/);
	await place.fill('2');
	await expect(place).toHaveAttribute('aria-valuetext', /^0:02 of/);
	await player(owen).getByRole('button', { name: 'Speed: 1' }).click();
	await player(owen).getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(async () => Number(await place.inputValue())).toBeGreaterThan(2.1);

	// Thrown away, nothing of it is left.
	await begin(ada);
	await bar(ada).getByRole('button', { name: 'Throw away' }).click();
	await expect(player(ada)).toHaveCount(1);
	await expect(bar(ada)).toHaveCount(0);
	expect(await files(owen, ws)).toHaveLength(1);

	// An audio file pasted in has the same player.
	await noteText(ada).focus();
	await pasteFiles(ada, [{ name: 'tune.mp3', type: 'audio/mpeg', size: 10 }]);
	await expect(ada.getByRole('region', { name: 'tune' })).toBeVisible();
	await expect.poll(() => files(owen, ws)).toContain('tune.mp3');
	// It is no sound at all: what can be done with it is to download it.
	const tune = ada.getByRole('region', { name: 'tune' });
	await expect(tune).toContainText('can’t play this kind of sound');
	await expect(tune.getByRole('button', { name: 'Try again' })).toHaveCount(0);
	const saved = ada.waitForEvent('download');
	await tune.getByRole('button', { name: 'Download' }).click();
	expect((await saved).suggestedFilename()).toBe('tune.mp3');
});

test('a voice note outlives its page and a lost connection', async ({ browser }) => {
	const { ada, owen, context, at, ws } = await two(browser);
	await context.setOffline(true);
	await begin(ada);
	await seconds(ada, 5);
	// Closed as a crash or a tap closes it: nothing is asked and nothing is stopped.
	await ada.close();

	const next = await context.newPage();
	await next.goto(at);
	await expect(player(next).getByRole('slider')).toHaveAttribute('aria-valuetext', /of 0:0[3-9]$/);
	expect(await files(owen, ws)).toEqual([]);
	await context.setOffline(false);
	await expect.poll(() => files(owen, ws), { timeout: 15_000 }).toHaveLength(1);
	await owen.goto(at);
	await expect(player(owen).getByRole('slider')).toHaveAttribute('aria-valuetext', /of 0:0[3-9]$/);
});

test('a voice note that cannot be had is asked for once, and again when the person asks', async ({
	browser
}) => {
	const { ada, owen, at } = await two(browser);
	await begin(ada);
	await seconds(ada, 1);
	await bar(ada).getByRole('button', { name: 'Stop' }).click();
	await synced(ada);
	await owen.addInitScript(() => {
		const real = window.fetch;
		const w = window as unknown as { asked: number; isAway: boolean };
		[w.asked, w.isAway] = [0, true];
		window.fetch = (what, how) => {
			if (!/\/file$/.test(String(what)) || !w.isAway) return real(what, how);
			w.asked++;
			return Promise.reject(new TypeError('away'));
		};
	});
	await owen.goto(at);
	await expect(player(owen)).toContainText('This recording needs a connection');
	await owen.waitForTimeout(500);
	expect(await owen.evaluate('asked')).toBe(1);
	await owen.evaluate('isAway = false');
	await player(owen).getByRole('button', { name: 'Try again' }).click();
	await expect(player(owen).getByRole('slider')).toBeVisible();
});

test('a quick note is recorded into', async ({ browser }, info) => {
	const { ada, ws } = await two(browser);
	await ada.goto('/unfiled');
	await controlled(ada);
	if (info.project.name === 'phone')
		await ada.locator('nav.tabs').getByRole('button', { name: 'Quick note' }).tap();
	else await ada.getByRole('button', { name: 'Quick note' }).first().click();
	const dialog = ada.getByRole('dialog', { name: 'Quick note' });
	await dialog.getByRole('button', { name: /^Record a voice note/ }).click();
	await seconds(ada, 1);
	// Closing it ends the recording, and keeps it.
	await dialog.getByRole('button', { name: 'Done' }).click();
	await expect.poll(() => files(ada, ws)).toHaveLength(1);
	const { items } = (await apiCall(ada, 'GET', `/notebooks/${ws}/notes`)).body;
	expect(items.some((n: { name: string }) => n.name.startsWith('Voice note, '))).toBe(true);
});
