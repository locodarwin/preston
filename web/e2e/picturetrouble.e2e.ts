// Pictures that wait on a device when something is wrong with them, with their note, with
// the device or with who is signed in: none is lost, or seen by someone else, without a word.
import { expect, test, type Page } from '@playwright/test';
import { SERVER } from '../playwright.config';
import {
	accept,
	apiCall,
	freshSignIn,
	makeSubnotebook,
	noteText,
	SIGNED_OUT,
	uniqueEmail
} from './helpers';
import {
	files,
	instead,
	paste,
	pasteFiles,
	picture,
	shows,
	two,
	uploads,
	waitingHere
} from './pictures';

test.use(SIGNED_OUT);
test.afterEach(({ browser }) => Promise.all(browser.contexts().map((c) => c.close())));

/** A picture in Recovered text, whole. */
async function recovered(page: Page, name: string) {
	await page.goto('/recovered');
	const entry = page.getByRole('article', { name });
	await expect(entry).toBeVisible();
	await expect
		.poll(() => entry.locator('img').evaluate((i: HTMLImageElement) => i.naturalWidth))
		.toBe(40);
	return entry;
}
const change = (page: Page, ws: string, note: string, fields: object) =>
	apiCall(page, 'PATCH', `/notebooks/${ws}/notes/${note}`, fields).then((r) =>
		expect(r.status, JSON.stringify(r.body)).toBe(200)
	);

test('its note is deleted, or moved where they can’t see it, meanwhile: it is in Recovered text', async ({
	browser
}) => {
	const { ada, owen, context, id, ws } = await two(browser);
	await context.setOffline(true);
	await noteText(ada).click();
	await paste(ada, 'boat.png');
	await shows(ada, 'boat');
	// Owen's own Unfiled, which is nobody else's.
	const me = (await apiCall(owen, 'GET', '/me')).body.id;
	await change(owen, ws, id, { subnotebook_id: null, unfiled_by: me });
	await context.setOffline(false);
	await expect(
		ada.getByText(/boat\.png could not be uploaded\. The note it was in was moved/)
	).toBeVisible();
	await expect.poll(() => waitingHere(ada)).toBe(0);
	const entry = await recovered(ada, 'boat.png');
	const saved = ada.waitForEvent('download');
	await entry.getByRole('button', { name: 'Save the file' }).click();
	expect((await saved).suggestedFilename()).toBe('boat.png');
	expect(await files(owen, ws)).toEqual([]);
});

test('its note is put in the trash meanwhile: it waits, says so, and goes when it is back', async ({
	browser
}) => {
	const { ada, owen, context, id, ws } = await two(browser);
	await context.setOffline(true);
	await noteText(ada).click();
	await paste(ada, 'boat.png');
	await shows(ada, 'boat');
	await change(owen, ws, id, { deleted_at: new Date().toISOString() });
	await context.setOffline(false);
	await expect(
		ada.getByText('boat.png is not uploaded yet: "The harbor" is in the trash.')
	).toBeVisible();
	expect(await waitingHere(ada)).toBe(1);
	await change(owen, ws, id, { deleted_at: null });
	await expect.poll(() => files(owen, ws)).toEqual(['boat.png']);
	expect(await waitingHere(ada)).toBe(0);
});

test('they may only read there by now: it is in Recovered text', async ({ browser }) => {
	const { ada, owen, context, ws, me } = await two(browser);
	const { id: sub, notes } = await makeSubnotebook(owen, ws, { name: 'Shore' }, [
		{ title: 'Shells', body: 'By the rocks' }
	]);
	const as = async (role: string) =>
		expect(
			(await apiCall(owen, 'PUT', `/notebooks/${ws}/subnotebooks/${sub}/people/${me}`, { role }))
				.status
		).toBe(204);
	await apiCall(owen, 'PUT', `/notebooks/${ws}/subnotebooks/${sub}/private`, { private: true });
	await as('editor');
	await ada.goto(`/notes?ws=${ws}&note=${notes[0]}`);
	await expect(noteText(ada)).toContainText('By the rocks');
	await context.setOffline(true);
	await noteText(ada).click();
	await paste(ada, 'boat.png');
	await shows(ada, 'boat');
	await as('reader');
	await context.setOffline(false);
	await expect(ada.getByText(/boat\.png could not be uploaded\./)).toBeVisible();
	await recovered(ada, 'boat.png');
	expect(await files(owen, ws)).toEqual([]);
});

test('no room in the notebook: it stays, says why, and goes once there is', async ({ browser }) => {
	const { ada, owen, at, ws } = await two(browser);
	const up = await uploads(ada);
	up.as((route) =>
		route.fulfill({ status: 413, json: { error: 'too_large', message: 'This notebook is full.' } })
	);
	await noteText(ada).click();
	await paste(ada, 'boat.png');
	await shows(ada, 'boat');
	await expect(
		ada.getByText('boat.png could not be uploaded. This notebook is full. It stays on this device.')
	).toBeVisible();
	up.as((route) => route.continue());
	await ada.goto(at);
	await shows(ada, 'boat');
	await expect.poll(() => files(owen, ws)).toEqual(['boat.png']);
});

test('no room on the device, too large, or no picture: said at once, and the text is as it was', async ({
	browser
}) => {
	const { ada, context } = await two(browser);
	await context.setOffline(true);
	await noteText(ada).click();
	await pasteFiles(ada, [{ name: 'huge.png', type: 'image/png', size: 25 * 1024 * 1024 + 1 }]);
	await expect(ada.getByText('huge.png is too large: 25 MB at most.')).toBeVisible();
	await pasteFiles(ada, [{ name: 'fake.png', type: 'image/png', text: '<script>1</script>' }]);
	await expect(ada.getByText('fake.png is not a picture that Preston can show.')).toBeVisible();
	await pasteFiles(ada, [{ name: 'photo.heic', type: 'image/heic', text: 'x' }]);
	await expect(ada.getByText('Images can be PNG, JPEG, GIF, WebP or SVG.')).toBeVisible();
	await ada.evaluate(() => {
		const full = () => {
			throw new DOMException('full', 'QuotaExceededError');
		};
		const put = IDBObjectStore.prototype.put;
		IDBObjectStore.prototype.put = function (...a: Parameters<typeof put>) {
			return this.name === 'pictures' ? full() : put.apply(this, a);
		};
	});
	await paste(ada, 'boat.png');
	await expect(
		ada.getByText('boat.png could not be added. This device has no room to keep it')
	).toBeVisible();
	await expect(noteText(ada)).toHaveText('Low tide');
	await expect(noteText(ada).locator('img:not(.ProseMirror-separator)')).toHaveCount(0);
	expect(await waitingHere(ada)).toBe(0);
	// With a connection it goes up all the same.
	await context.setOffline(false);
	await paste(ada, 'boat.png');
	await shows(ada, 'boat');
});

test('a session that ends keeps it for the same person, and it goes when they are back', async ({
	browser
}) => {
	const { ada, owen, context, at, ws, email } = await two(browser);
	await context.setOffline(true);
	await noteText(ada).click();
	await paste(ada, 'boat.png');
	await shows(ada, 'boat');
	await context.request.post('/api/v1/auth/sign-out', { headers: { Origin: SERVER } });
	await context.setOffline(false);
	await expect(ada).toHaveURL(/login/);
	await expect(
		ada.getByText(/^You were signed out\. Sign in again to send .*1 picture/)
	).toBeVisible();
	expect(await waitingHere(ada)).toBe(1);
	const back = await freshSignIn(context, email);
	await expect.poll(() => files(owen, ws)).toEqual(['boat.png']);
	await expect.poll(() => waitingHere(back)).toBe(0);
	await back.goto(at);
	await shows(back, 'boat');
	await owen.goto(at);
	await shows(owen, 'boat');
});

test('signing out counts it, and someone else who signs in neither sees nor sends it', async ({
	browser
}) => {
	const { ada, owen, context, at, ws } = await two(browser);
	const theirs = await uploads(ada);
	theirs.hold();
	await noteText(ada).click();
	await paste(ada, 'boat.png');
	await shows(ada, 'boat');
	await ada.goto('/settings');
	await ada.getByRole('button', { name: 'Sign out', exact: true }).first().click();
	await expect(
		ada
			.getByRole('alert')
			.filter({ hasText: '1 change not sent yet. Signing out here deletes it.' })
	).toBeVisible({ timeout: 10_000 });
	expect(await waitingHere(ada)).toBe(1);

	// The session ends elsewhere, and Bo signs in on the same device.
	theirs.as((route) => route.abort());
	await context.request.post('/api/v1/auth/sign-out', { headers: { Origin: SERVER } });
	await ada.goto('/');
	await expect(ada).toHaveURL(/login/);
	await expect(ada.getByText('Sign in again to send 1 picture not sent yet.')).toBeVisible();
	expect(await waitingHere(ada)).toBe(1);
	const email = uniqueEmail('bo');
	await apiCall(owen, 'POST', `/notebooks/${ws}/invites`, { email, role: 'member' });
	await accept(() => browser.newContext(SIGNED_OUT), email, 'Bo');
	theirs.as((route) => route.continue());
	const bo = await freshSignIn(context, email);
	await bo.goto(at);
	await expect(instead(bo)).toHaveText('Picture on its way: boat.');
	await expect(picture(bo, 'boat')).toHaveCount(0);
	await expect.poll(() => waitingHere(bo)).toBe(0);
	await bo.goto('/recovered');
	await expect(bo.getByText('No recovered text')).toBeVisible();
	expect(await files(owen, ws)).toEqual([]);
});
