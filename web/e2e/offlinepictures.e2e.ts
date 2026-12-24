// Pictures put in a note with no connection: they show at once, outlast a reload and a
// closed tab, and go up by themselves later. Meanwhile, and when something goes wrong,
// nobody sees a broken image, and none is lost without a word.
import { expect, test, type Page } from './test';
import {
	apiCall,
	controlled,
	make,
	makeNote,
	noteAt,
	noteText,
	pngBuffer,
	serverNote,
	SIGNED_OUT,
	synced
} from './helpers';
import {
	files,
	instead,
	paste,
	pasteIn,
	picture,
	shows,
	two,
	uploads,
	waitingHere
} from './pictures';

test.use(SIGNED_OUT);
test('pasted offline, a picture shows, outlasts a reload and a closed tab, and goes up by itself', async ({
	browser
}) => {
	const { ada, owen, context, id, at, ws } = await two(browser);
	await owen.goto(at);
	await expect(noteText(owen)).toContainText('Low tide');

	await context.setOffline(true);
	await noteText(ada).click();
	await ada.keyboard.press('ControlOrMeta+End');
	await paste(ada, 'boat.png');
	await shows(ada, 'boat');
	await ada.keyboard.type('Seen from the quay');
	await ada.reload();
	await shows(ada, 'boat');
	await expect(noteText(ada)).toContainText('Seen from the quay');

	// The tab is closed, and the next one opens somewhere else.
	await ada.close();
	const next = await context.newPage();
	await next.goto('/');
	await expect(next.getByRole('heading', { level: 1 })).toBeAttached();
	expect(await files(owen, ws)).toEqual([]);
	await context.setOffline(false);

	await shows(owen, 'boat');
	await expect(noteText(owen)).toContainText('Seen from the quay');
	expect(await files(owen, ws)).toEqual(['boat.png']);
	expect((await serverNote(owen, ws, id)).body).toMatch(/!\[boat\]\(\/api\/v1\/notebooks\//);
	await next.goto(at);
	await shows(next, 'boat');
});

test('someone else sees that a picture is on its way, then the picture by itself', async ({
	browser
}) => {
	const { ada, owen, at } = await two(browser);
	const asked: string[] = [];
	owen.on('request', (r) => void (/attachments\/[^/]+\/file/.test(r.url()) && asked.push(r.url())));
	await owen.clock.install();
	await owen.goto(at);
	await expect(noteText(owen)).toContainText('Low tide');
	const go = (await uploads(ada)).hold();
	await noteText(ada).click();
	await paste(ada, 'boat.png');
	await shows(ada, 'boat');
	await expect(instead(owen)).toHaveText('Picture on its way: boat.');
	await expect(picture(owen, 'boat')).toHaveCount(0);
	expect(asked).toEqual([]);

	// Hours later it has not come, and it says so. A reload says the same.
	await owen.clock.fastForward('01:05:00');
	await owen.clock.fastForward('00:15');
	const late = 'This picture has not come: boat. It may still be on the device it was added on.';
	await expect(instead(owen)).toHaveText(late);

	go();
	await shows(owen, 'boat');
	await expect(instead(owen)).toHaveCount(0);
});

test('dropped, chosen and chosen from Files, offline, and in the list of the note’s images', async ({
	browser
}) => {
	const { ada, context, owen, ws } = await two(browser);
	const kept = await ada.evaluate(
		async ({ ws, data }) => {
			const form = new FormData();
			const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
			form.append('file', new Blob([bytes], { type: 'image/png' }), 'chart.png');
			const res = await fetch(`/api/v1/notebooks/${ws}/file-uploads`, {
				method: 'POST',
				body: form
			});
			const { version } = await res.json();
			// Seen here once, so it is on this device.
			await (await fetch(`/api/v1/notebooks/${ws}/file-versions/${version.id}/file`)).blob();
			return res.status;
		},
		{ ws, data: pngBuffer(50, 20).toString('base64') }
	);
	expect(kept).toBe(201);
	await synced(ada);
	await context.setOffline(true);

	const insert = async () => {
		await noteText(ada).click();
		await ada.keyboard.press('ControlOrMeta+End');
		await ada.keyboard.press('Enter');
		await ada.keyboard.type('/image');
		await expect(ada.getByRole('option', { name: 'Image' })).toBeVisible();
		await ada.keyboard.press('Enter');
		const dialog = ada.getByRole('dialog', { name: 'Insert an image' });
		await expect(dialog).toBeVisible();
		return dialog;
	};
	// As a phone hands over one just taken, too.
	let dialog = await insert();
	await dialog
		.locator('input[type="file"]')
		.setInputFiles({ name: 'taken.png', mimeType: 'image/png', buffer: pngBuffer(40, 30) });
	await expect(dialog).toBeHidden();
	await shows(ada, 'taken');

	dialog = await insert();
	await dialog.getByLabel('From a link').fill('https://example.com/a.png');
	await dialog.getByRole('button', { name: 'Put in' }).click();
	await expect(dialog.getByText('Adding an image needs a connection.')).toBeVisible();
	await dialog.getByRole('button', { name: 'Files', exact: true }).click();
	await dialog.getByRole('button', { name: 'Notebook Files' }).click();
	await dialog.getByRole('button', { name: 'chart.png' }).click();
	if (!(await ada.evaluate(() => 'caches' in window))) {
		// Over plain HTTP the browser keeps no files for the app (Cache Storage), and it says so.
		const why = 'That image is not on this device. Getting it needs a connection.';
		await expect(dialog.getByText(why)).toBeVisible();
		await expect(dialog.getByText('Adding an image needs a connection.')).toHaveCount(0);
		await dialog.getByRole('button', { name: 'This note', exact: true }).click();
		await expect(dialog.getByText(why)).toHaveCount(0);
		return;
	}
	await expect(dialog).toBeHidden();
	await shows(ada, 'chart', 50);

	await noteText(ada).evaluate((el, data) => {
		const dt = new DataTransfer();
		const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
		dt.items.add(new File([bytes], 'dropped.png', { type: 'image/png' }));
		const { left, top } = el.getBoundingClientRect();
		const where = { clientX: left + 20, clientY: top + 10 };
		el.dispatchEvent(
			new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, ...where })
		);
	}, pngBuffer(40, 30).toString('base64'));
	await shows(ada, 'dropped');

	// Those that wait are among the note's images, to be put in again.
	dialog = await insert();
	const list = dialog.getByRole('list', { name: 'Images on this note' });
	await expect(list.getByRole('button')).toHaveText(['taken.png', 'chart.png', 'dropped.png']);
	await expect
		.poll(() =>
			list.locator('img').evaluateAll((all) => all.map((i) => (i as HTMLImageElement).naturalWidth))
		)
		.toEqual([40, 50, 40]);
	await list.getByRole('button', { name: 'taken.png' }).click();
	await expect(picture(ada, 'taken')).toHaveCount(2);

	await context.setOffline(false);
	await expect.poll(() => files(owen, ws)).toEqual(['chart.png', 'dropped.png', 'taken.png']);
});

test('what the server must have first says it needs a connection', async ({ browser }) => {
	const { ada, context, id, ws } = await two(browser);
	const sign = { note_id: id, name: 'Sign', kind: 'picture', value: '' };
	await make(ada, ws, 'note-fields', sign);
	await expect(ada.getByRole('button', { name: 'Choose a picture for Sign' })).toBeVisible();
	await context.setOffline(true);
	const says = ada.getByText('This picture needs a connection.');
	const choose = async (name: string) => {
		const dialog = ada.getByRole('dialog', { name });
		await dialog
			.locator('input[type="file"]')
			.setInputFiles({ name: 'sign.png', mimeType: 'image/png', buffer: pngBuffer(40, 30) });
		await expect(says.last()).toBeVisible();
		await expect(dialog).toBeVisible();
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await expect(says).toHaveCount(0, { timeout: 15_000 });
	};
	await ada.getByRole('button', { name: 'Choose a picture for Sign' }).click();
	await choose('Choose a picture');
	await ada.getByRole('button', { name: 'More for this note' }).click();
	const menu = ada.locator('.menu:popover-open').or(ada.getByRole('menu'));
	await menu.getByText('Add a picture…').click();
	await choose('Choose a picture');
});

test('a connection that fails, or an answer that is lost: it waits, says so, and is there once', async ({
	browser
}) => {
	const { ada, owen, at, ws } = await two(browser);
	const up = await uploads(ada);
	up.as((route) => route.abort('connectionreset'));
	await noteText(ada).click();
	await paste(ada, 'boat.png');
	await shows(ada, 'boat');
	await expect.poll(() => up.seen.length).toBe(1);
	await ada.goto('/');
	await expect(ada.locator('.sync').filter({ hasText: /1 picture/ })).toBeVisible();
	expect(await files(owen, ws)).toEqual([]);
	// The server took it, and the connection died before it could say so.
	up.as(async (route) => {
		await route.fetch();
		await route.abort('connectionreset');
	});
	await ada.reload();
	await expect.poll(() => files(owen, ws)).toEqual(['boat.png']);
	up.as((route) => route.continue());
	await ada.goto(at);
	await expect.poll(() => waitingHere(ada)).toBe(0);
	await expect(ada.locator('.sync').filter({ hasText: /1 picture/ })).toHaveCount(0);
	expect(await files(owen, ws)).toEqual(['boat.png']);
	await shows(ada, 'boat');
});

test('undone, done again, deleted and copied to another note, before and after it is sent', async ({
	browser
}) => {
	const { ada, owen, context, at, ws, id } = await two(browser);
	const second = await makeNote(ada, ws, { title: 'Quay', body: 'Second' });
	await context.setOffline(true);
	await noteText(ada).click();
	await ada.keyboard.press('ControlOrMeta+End');
	await paste(ada, 'boat.png');
	await shows(ada, 'boat');
	await ada.keyboard.press('ControlOrMeta+z');
	await expect(picture(ada, 'boat')).toHaveCount(0);
	await ada.keyboard.press('ControlOrMeta+Shift+z');
	await shows(ada, 'boat');

	/** Copies all of the open note, and pastes it at the end of another. */
	const copyTo = async (to: string, says: string) => {
		await noteText(ada).click();
		await ada.keyboard.press('ControlOrMeta+a');
		const copied = await noteText(ada).evaluate((el) => {
			const dt = new DataTransfer();
			const init = { bubbles: true, cancelable: true, clipboardData: dt };
			el.dispatchEvent(new ClipboardEvent('copy', init));
			return { html: dt.getData('text/html'), text: dt.getData('text/plain') };
		});
		await ada.goto(to);
		await expect(noteText(ada)).toContainText(says);
		await noteText(ada).click();
		await ada.keyboard.press('ControlOrMeta+End');
		await noteText(ada).evaluate((el, { html, text }) => {
			const dt = new DataTransfer();
			dt.setData('text/html', html);
			dt.setData('text/plain', text);
			const init = { bubbles: true, cancelable: true, clipboardData: dt };
			el.dispatchEvent(new ClipboardEvent('paste', init));
		}, copied);
	};
	await copyTo(noteAt(ws, second), 'Second');
	await shows(ada, 'boat');
	// Taken out of the first, where it was put: it is that note's still, and goes up.
	await ada.goto(at);
	await shows(ada, 'boat');
	await noteText(ada).click();
	await ada.keyboard.press('ControlOrMeta+a');
	await ada.keyboard.press('Delete');
	await expect(picture(ada, 'boat')).toHaveCount(0);
	await context.setOffline(false);
	await expect.poll(() => files(owen, ws)).toEqual(['boat.png']);
	await owen.goto(noteAt(ws, second));
	await shows(owen, 'boat');

	// Copied once more, now that it is on the server.
	const third = await makeNote(ada, ws, { title: 'Pier', body: 'Third' });
	await ada.goto(noteAt(ws, second));
	await shows(ada, 'boat');
	await copyTo(noteAt(ws, third), 'Third');
	await shows(ada, 'boat');
	expect(await files(owen, ws)).toEqual(['boat.png']);
	await expect.poll(async () => (await serverNote(ada, ws, id)).body.trim()).toBe('');
});

test('a quick note and a comment take one offline', async ({ browser }) => {
	const { ada, owen, context, at, ws } = await two(browser);
	await context.setOffline(true);
	const comments = ada.getByRole('button', { name: /^Comments on this note/ });
	await comments.click();
	await ada.getByRole('button', { name: 'Comment on the note' }).first().click();
	const box = ada.getByLabel('Your comment on the note');
	await expect(box).toBeFocused();
	await pasteIn(box, 'reeds.png');
	await expect(box.getByRole('img', { name: 'reeds' })).toBeVisible();
	await ada.getByRole('button', { name: 'Comment', exact: true }).click();
	const thread = (page: Page) => page.getByRole('article', { name: 'Comments on the note' });
	const drawn = (page: Page) => thread(page).getByRole('img', { name: 'reeds' });
	await expect(drawn(ada)).toBeVisible();
	await expect.poll(() => drawn(ada).evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(40);

	await ada.goto('/');
	await ada.getByRole('button', { name: 'Quick note' }).first().click();
	const quick = ada.getByRole('dialog', { name: 'Quick note' }).getByRole('textbox', {
		name: 'Note',
		exact: true
	});
	await expect(quick).toHaveAttribute('contenteditable', 'true');
	await pasteIn(quick, 'heron.png');
	await expect(quick.getByRole('img', { name: 'heron' })).toBeVisible();
	await ada.keyboard.press('Escape');
	await ada.reload();
	expect(await waitingHere(ada)).toBe(2);
	await context.setOffline(false);
	await expect.poll(() => waitingHere(ada)).toBe(0);
	await expect.poll(() => files(owen, ws)).toEqual(['reeds.png']);
	expect(await files(ada, ws)).toEqual(['heron.png', 'reeds.png']);
	await owen.goto(at);
	await owen.getByRole('button', { name: /^Comments on this note/ }).click();
	await expect(drawn(owen)).toBeVisible();
	await expect.poll(() => drawn(owen).evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(40);
});

test('history shows one that is still to be sent, and to others that it is on its way', async ({
	browser
}) => {
	const { ada, owen, at, ws, id } = await two(browser);
	(await uploads(ada)).hold();
	await noteText(ada).click();
	await ada.keyboard.press('ControlOrMeta+End');
	await paste(ada, 'boat.png');
	await shows(ada, 'boat');
	await expect.poll(async () => (await serverNote(ada, ws, id)).body).toContain('![boat]');
	// A version of its own, so that this one is an earlier one.
	const { body } = await serverNote(owen, ws, id);
	await apiCall(owen, 'PATCH', `/notebooks/${ws}/notes/${id}`, { body: `${body}\n\nLater.` });
	await owen.goto(at);
	for (const page of [ada, owen]) {
		await expect(noteText(page)).toContainText('Later.');
		const done = page.getByRole('button', { name: 'Done', exact: true });
		if (await done.isVisible()) await done.click();
		await page.getByRole('button', { name: 'More for this note' }).click();
		await page
			.getByRole('menuitem', { name: 'History', exact: true })
			.or(page.getByRole('button', { name: 'History', exact: true }))
			.click();
		const dialog = page.getByRole('dialog', { name: 'History of The harbor' });
		const versions = dialog.getByRole('list', { name: 'Versions' }).getByRole('button');
		await expect(versions).not.toHaveCount(0);
		const img = dialog.getByRole('img', { name: 'boat' }).first();
		if (page === ada) {
			await expect(img).toBeVisible();
			await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(40);
		} else {
			await expect(dialog.getByText('Picture on its way: boat.').first()).toBeVisible();
			await expect(img).toHaveCount(0);
		}
	}
});

test('it outlasts a crash, and goes once from several tabs', async ({ browser }) => {
	const { ada, owen, context, at, ws } = await two(browser);
	const up = await uploads(ada);
	await context.setOffline(true);
	await noteText(ada).click();
	await paste(ada, 'boat.png', 'map.png');
	await shows(ada, 'boat');
	await shows(ada, 'map');
	const crashed = ada.waitForEvent('crash');
	const cdp = await context.newCDPSession(ada);
	void cdp.send('Page.crash').catch(() => {});
	await crashed;
	await ada.close();
	const tabs = [await context.newPage(), await context.newPage(), await context.newPage()];
	for (const tab of tabs) {
		await tab.goto(at);
		await shows(tab, 'boat');
		await shows(tab, 'map');
	}
	expect(up.seen).toEqual([]);
	await context.setOffline(false);
	await expect.poll(() => files(owen, ws)).toEqual(['boat.png', 'map.png']);
	await expect.poll(() => waitingHere(tabs[0])).toBe(0);
	for (const tab of tabs) {
		await expect
			.poll(() => picture(tab, 'boat').evaluate((i: HTMLImageElement) => i.src))
			.toContain('/attachments/');
		await shows(tab, 'map');
	}
	expect(up.seen.sort()).toEqual(['boat.png', 'map.png']);
});

test('many large pictures go one at a time, and what the browser lent for them is given back', async ({
	browser
}) => {
	const { ada, owen, context, ws } = await two(browser);
	await context.addInitScript(() => {
		const lent = new Set<string>();
		Object.assign(window, { lent });
		const [make, end] = [URL.createObjectURL, URL.revokeObjectURL];
		URL.createObjectURL = (b) => {
			const url = make.call(URL, b);
			lent.add(url);
			return url;
		};
		URL.revokeObjectURL = (url) => {
			lent.delete(url);
			end.call(URL, url);
		};
	});
	await ada.reload();
	await expect(noteText(ada)).toContainText('Low tide');
	await controlled(ada);
	const lent = () => ada.evaluate(() => (window as unknown as { lent: Set<string> }).lent.size);
	const before = await lent();
	let [now, most] = [0, 0];
	const up = await uploads(ada);
	up.as(async (route) => {
		most = Math.max(most, ++now);
		const answer = await route.fetch();
		now--;
		await route.fulfill({ response: answer });
	});
	await context.setOffline(true);
	const names = Array.from({ length: 12 }, (_, i) => `p${10 + i}.png`);
	await noteText(ada).click();
	// Of 4 MB each: a small picture with more after its end, which nothing draws.
	await noteText(ada).evaluate(
		(el, { data, names }) => {
			const dt = new DataTransfer();
			const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
			for (const [i, name] of names.entries()) {
				const more = new Uint8Array(4 * 1024 * 1024).fill(i);
				dt.items.add(new File([bytes, more], name, { type: 'image/png' }));
			}
			const init = { bubbles: true, cancelable: true, clipboardData: dt };
			el.dispatchEvent(new ClipboardEvent('paste', init));
		},
		{ data: pngBuffer(40, 30).toString('base64'), names }
	);
	for (const name of names) await shows(ada, name.replace('.png', ''));
	expect(await lent()).toBe(before + 12);
	// Another page of the app shows none of them.
	await ada.evaluate(() => document.querySelector<HTMLElement>('a[href="/trash"]')!.click());
	await expect(noteText(ada)).toBeHidden();
	await expect.poll(lent, { timeout: 10_000 }).toBe(before);
	await ada.goBack();
	await shows(ada, 'p10');
	await context.setOffline(false);
	await expect.poll(() => files(owen, ws), { timeout: 20_000 }).toEqual(names);
	expect(most).toBe(1);
	await expect.poll(lent, { timeout: 10_000 }).toBe(before);
	await shows(ada, 'p21');
});
