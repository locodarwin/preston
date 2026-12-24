// An email to someone's private address is a note in their Unfiled. The server under test reads
// a folder in place of a mailbox.
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from './test';
import { axe } from './axe';
import { DATA, newOwner, SIGNED_OUT } from './helpers';

test.use(SIGNED_OUT);

test('an email becomes a note in Unfiled, and a stranger is turned away', async ({ browser }) => {
	const { page, email } = await newOwner(browser);
	await page.goto('/settings/email');
	await page.getByRole('button', { name: 'Make my address' }).click();
	const address = await page.getByLabel('Your address').inputValue();
	expect(address).toMatch(/^preston\+[a-z0-9]+@example\.com$/);
	await axe(page);

	const inbox = join(DATA, 'inbox');
	await mkdir(inbox, { recursive: true });
	const send = async (id: string, lines: string[]) => {
		const file = join(inbox, `${Date.now()}-${id}`);
		await writeFile(file, [`Message-ID: <${file}>`, ...lines].join('\r\n'));
		await rename(file, `${file}.eml`);
	};
	await send('stranger', [
		'From: stranger@example.net',
		`To: ${address}`,
		'Subject: Buy this',
		'',
		'Now.'
	]);
	await send('mine', [
		`From: ${email}`,
		`To: ${address}`,
		'Subject: Fwd: Roof quote',
		'Content-Type: text/html; charset=utf-8',
		'',
		'<h2>Costs</h2><p>It is <b>400</b>.</p><script>document.title = "ran"</script>',
		'<img src="https://example.net/seen.png" onerror="document.title = \'ran\'">'
	]);
	await expect(async () => {
		await page.reload();
		await expect(
			page.getByRole('list', { name: 'Email lately' }).getByRole('listitem')
		).toHaveCount(2, { timeout: 1000 });
	}).toPass({ timeout: 20_000 });
	const lately = page.getByRole('list', { name: 'Email lately' });
	await expect(lately).toContainText('not from an address you allow');
	await lately.getByRole('link', { name: 'Roof quote' }).click();
	const note = page.locator('#main');
	await expect(note.getByRole('heading', { name: 'Costs' })).toBeVisible();
	await expect(note.locator('strong', { hasText: '400' })).toBeVisible();
	await expect(note.locator('img[src*="example.net"]')).toHaveCount(0);
	await expect(page).not.toHaveTitle(/ran/);
});
