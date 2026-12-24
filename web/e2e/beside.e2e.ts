// Two notes side by side.
import { expect, test } from './test';
import { apiCall, makeNote, noteAt, OWNER } from './helpers';

test.use({ storageState: OWNER });

test('a note is written in beside another, and the same note on both sides', async ({
	page,
	isMobile
}) => {
	test.skip(isMobile, 'a phone has no room for two');
	await page.setViewportSize({ width: 1500, height: 900 });
	await page.goto('/');
	const ws: string = (await apiCall(page, 'POST', '/notebooks', { name: `Beside ${Date.now()}` }))
		.body.id;
	const moon = await makeNote(page, ws, { title: 'Moon', body: 'It pulls.' });
	const harbor = await makeNote(page, ws, {
		title: 'Harbor',
		body: `Boats.\n\nSee [Moon](/notes?note=${moon}).`
	});
	const bodyOf = async (id: string) =>
		(await apiCall(page, 'GET', `/notebooks/${ws}/notes/${id}`)).body.body;
	const main = page.getByLabel('Note', { exact: true });
	const pane = page.getByRole('region', { name: 'Note beside' });
	const beside = pane.getByRole('textbox', { name: 'Note beside' });

	await page.goto(noteAt(ws, moon));
	await expect(main).toContainText('It pulls.');
	await main.click();
	await page.keyboard.press('Control+Alt+s');
	await pane.getByRole('button', { name: 'Choose a note…' }).click();
	await page.getByRole('combobox', { name: 'Note' }).fill('Harb');
	await page.getByRole('option', { name: /Harbor/ }).click();
	await expect(beside).toContainText('Boats.');
	await beside.getByText('Boats.').click();
	await page.keyboard.press('End');
	await page.keyboard.type(' Nets.');
	await expect.poll(() => bodyOf(harbor)).toContain('Boats. Nets.');
	await page.screenshot({ path: '../tmp/look/beside.png' });

	// A link there opens there: the same note twice.
	await beside.getByRole('link', { name: 'Moon' }).click({ modifiers: ['ControlOrMeta'] });
	await expect(beside).toContainText('It pulls.');
	await main.getByText('It pulls.').click();
	await page.keyboard.press('End');
	await page.keyboard.type(' Left.');
	await expect(beside).toContainText('It pulls. Left.');
	await beside.getByText('It pulls.').click();
	await page.keyboard.press('End');
	await page.keyboard.type(' Right.');
	await expect(main).toContainText('It pulls. Left. Right.');
	await main.getByText('It pulls.').click();
	await page.keyboard.press('ControlOrMeta+z');
	await expect(main).toHaveText('It pulls. Right.');
	await expect(beside).toHaveText('It pulls. Right.');
	await expect.poll(() => bodyOf(moon)).toBe('It pulls. Right.');

	await page.reload();
	await expect(beside).toContainText('It pulls. Right.');
	await pane.getByRole('button', { name: 'Close the note beside' }).click();
	await expect(pane).toBeHidden();
	await expect(main).toHaveText('It pulls. Right.');
});
