// A picture or a file that someone may no longer see: neither the browser's cache nor what
// this device keeps for want of a connection shows it to them again.
import { expect, test, type Page } from './test';
import {
	apiCall,
	controlled,
	makeNote,
	makeSubnotebook,
	newMember,
	newOwner,
	noteAt,
	noteText,
	pngBuffer,
	SIGNED_OUT,
	synced
} from './helpers';
import { SERVER } from '../playwright.config';

/** What asking for an address gives in the page, as a picture in it would. 0 for nothing at all. */
const ask = (page: Page, src: string) =>
	page.evaluate(
		(u) =>
			fetch(u).then(
				(r) => r.status,
				() => 0
			),
		src
	);
/** The files this device keeps, by their addresses. */
const held = (page: Page) =>
	page.evaluate(async () =>
		(await (await caches.open('preston-files')).keys()).map((r) => new URL(r.url).pathname)
	);

test('a file that goes out of sight is not shown again, with a connection or without', async ({
	browser
}) => {
	const { page: owner } = await newOwner(browser, 'Owen');
	const { page, context, notebook } = await newMember(
		owner,
		() => browser.newContext(SIGNED_OUT),
		'Ben'
	);
	const ws = notebook.id;
	const { id: shed } = await makeSubnotebook(owner, ws, { name: 'Shed' });
	const id = await makeNote(owner, ws, { title: 'The harbor', body: 'Ships.' });
	const sends = async (path: string, more = {}) => {
		const up = await owner.request.post(`/api/v1/notebooks/${ws}/${path}`, {
			headers: { Origin: SERVER },
			multipart: {
				...more,
				file: { name: 'boat.png', mimeType: 'image/png', buffer: pngBuffer(40, 40) }
			}
		});
		expect(up.status()).toBeLessThan(300);
		return up.json();
	};
	const picture = `/api/v1/notebooks/${ws}/attachments/${(await sends(`notes/${id}/attachments`)).id}/file`;
	await sends('file-uploads', { subnotebook_id: shed });
	const versions = await apiCall(owner, 'GET', `/notebooks/${ws}/file-versions`);
	const file = `/api/v1/notebooks/${ws}/file-versions/${versions.body.items[0].id}/file`;

	await page.goto(noteAt(ws, id));
	await controlled(page);
	await expect(noteText(page)).toContainText('Ships.');
	for (const src of [picture, file]) {
		expect(await ask(page, src)).toBe(200);
		await expect.poll(() => held(page)).toContain(src);
	}
	// They open with no connection, as before.
	await context.setOffline(true);
	for (const src of [picture, file]) expect(await ask(page, src)).toBe(200);
	await context.setOffline(false);

	const moved = await apiCall(owner, 'POST', `/notebooks/${ws}/note-moves`, { note_ids: [id] });
	expect(moved.status).toBe(200);
	await expect(noteText(page)).toBeHidden();
	const own = await apiCall(owner, 'PUT', `/notebooks/${ws}/subnotebooks/${shed}/private`, {
		private: true,
		keep: []
	});
	expect(own.status).toBe(204);
	await synced(page);
	await expect.poll(() => held(page)).toEqual([]);
	await context.setOffline(true);
	for (const src of [picture, file]) expect(await ask(page, src)).toBe(0);
	await context.setOffline(false);
	for (const src of [picture, file]) expect(await ask(page, src)).toBe(404);

	// Nor what they may see, once they have signed out.
	const mine = await makeNote(page, ws, { title: 'Mine', body: 'Mine.' });
	const up = await page.request.post(`/api/v1/notebooks/${ws}/notes/${mine}/attachments`, {
		headers: { Origin: SERVER },
		multipart: { file: { name: 'b.png', mimeType: 'image/png', buffer: pngBuffer(40, 40) } }
	});
	const src = `/api/v1/notebooks/${ws}/attachments/${(await up.json()).id}/file`;
	expect(await ask(page, src)).toBe(200);
	await page.request.post('/api/v1/auth/sign-out', { headers: { Origin: SERVER } });
	expect(await ask(page, src)).toBe(401);
});
