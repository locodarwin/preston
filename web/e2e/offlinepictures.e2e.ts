// Pictures put in a note with no connection: they show at once, outlast a reload and a
// closed tab, and go up by themselves later. Meanwhile, and when something goes wrong,
// nobody sees a broken image, and none is lost without a word.
import { expect, test, type Browser, type Page } from '@playwright/test';
import {
	controlled,
	makeNote,
	newMember,
	newOwner,
	noteAt,
	noteText,
	pngBuffer,
	serverNote,
	SIGNED_OUT,
	synced
} from './helpers';

test.use(SIGNED_OUT);
test.afterEach(({ browser }) => Promise.all(browser.contexts().map((c) => c.close())));

/** Ada with a note open, and Owen, who owns the notebook and can watch. */
async function two(browser: Browser, body = 'Low tide') {
	const { page: owen, context: watching } = await newOwner(browser, 'Owen');
	const made = await newMember(owen, () => browser.newContext(SIGNED_OUT), 'Ada');
	const { page: ada, notebook } = made;
	const id = await makeNote(ada, notebook.id, { title: 'The harbor', body });
	const at = noteAt(notebook.id, id);
	await ada.goto(at);
	await expect(noteText(ada)).toContainText(body);
	await controlled(ada);
	await synced(ada);
	return { ...made, ada, owen, watching, id, at, ws: notebook.id };
}

/** Pastes pictures into the open note, as a screenshot pasted is. */
async function paste(page: Page, ...names: string[]) {
	const data = pngBuffer(40, 30).toString('base64');
	await noteText(page).evaluate(
		(el, { data, names }) => {
			const dt = new DataTransfer();
			const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
			for (const name of names) dt.items.add(new File([bytes], name, { type: 'image/png' }));
			const init = { bubbles: true, cancelable: true, clipboardData: dt };
			el.dispatchEvent(new ClipboardEvent('paste', init));
		},
		{ data, names }
	);
}
const picture = (page: Page, name: string) => noteText(page).getByRole('img', { name });
/** The picture itself is there, and no broken image. */
async function shows(page: Page, name: string, width = 40) {
	await expect(picture(page, name)).toBeVisible();
	await expect
		.poll(() => picture(page, name).evaluate((i: HTMLImageElement) => i.naturalWidth))
		.toBe(width);
}
/** The note's own files on the server, by name. */
const files = async (page: Page, ws: string) => {
	const res = await page.context().request.get(`/api/v1/notebooks/${ws}/note-attachments`);
	return ((await res.json()).items as { filename: string }[]).map((f) => f.filename).sort();
};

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
