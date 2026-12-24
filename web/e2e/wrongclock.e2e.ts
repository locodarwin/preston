// A device whose clock is wrong, or is changed while someone writes: all that is written
// reaches the server, in order, and nobody is told of a trouble they do not have.
import { expect, test } from './test';
import { newPerson, noteText, openNote, serverNote, SIGNED_OUT } from './helpers';

const MINUTE = 60_000;

for (const [first, then] of [
	[0, 45],
	[0, -45],
	[45, 0],
	[-45, 0]
])
	test(`a clock that is ${first} minutes off, and then ${then}`, async ({ browser }) => {
		const { page, context, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Jo');
		await context.addInitScript((ms) => {
			const Real = Date;
			const page = globalThis as unknown as { clockIsOff: number };
			page.clockIsOff = ms;
			const now = () => Real.now() + page.clockIsOff;
			globalThis.Date = class extends Real {
				constructor(...given: unknown[]) {
					super(...((given.length ? given : [now()]) as [number]));
				}
				static now = now;
			} as DateConstructor;
		}, first * MINUTE);
		const id = await openNote(page, notebook.id, { body: 'Begun.' });
		const text = noteText(page);
		await expect(text).toContainText('Begun.');
		await text.click();
		await page.keyboard.press('Control+End');
		await page.keyboard.type(' Sent at once.');
		// Asked just as the connection comes back, this can be too early: then it is asked again.
		const body = () =>
			serverNote(page, notebook.id, id).then(
				(note) => note.body,
				() => ''
			);
		await expect.poll(body).toContain('Begun. Sent at once.');

		// Nobody tells it the time while it has no connection.
		await context.setOffline(true);
		await page.keyboard.type(' Before,');
		await page.waitForTimeout(800);
		await page.evaluate((ms) => Object.assign(globalThis, { clockIsOff: ms }), then * MINUTE);
		await page.keyboard.type(' and after.');
		await page.waitForTimeout(800);
		await context.setOffline(false);
		await expect.poll(body, { timeout: 15_000 }).toContain('Sent at once. Before, and after.');
		await page.keyboard.type(' And on.');
		await expect.poll(body).toContain('Before, and after. And on.');
		await expect(text).toContainText('Begun. Sent at once. Before, and after. And on.');
		await expect(page.getByText(/could not be saved|Recovered text|not saved/)).toHaveCount(0);
	});
