// What the tests of pictures that wait on a device have in common.
import { expect, type Browser, type Locator, type Page, type Route } from '@playwright/test';
import {
	apiCall,
	controlled,
	makeNote,
	newMember,
	newOwner,
	noteAt,
	noteText,
	pngBuffer,
	SIGNED_OUT,
	synced
} from './helpers';

/** Ada with a note open, and Owen, who owns the notebook and can watch. */
export async function two(browser: Browser, body = 'Low tide') {
	const { page: owen, context: watching } = await newOwner(browser, 'Owen');
	const made = await newMember(owen, () => browser.newContext(SIGNED_OUT), 'Ada');
	const { page: ada, notebook } = made;
	const id = await makeNote(ada, notebook.id, { title: 'The harbor', body });
	const at = noteAt(notebook.id, id);
	await ada.goto(at);
	await expect(noteText(ada)).toContainText(body);
	await controlled(ada);
	await synced(ada);
	const me: string = (await apiCall(ada, 'GET', '/me')).body.id;
	return { ...made, ada, owen, watching, id, at, me, ws: notebook.id };
}

/** Pastes files made of words, or of nothing at some size, into the open note. */
export async function pasteFiles(
	page: Page,
	files: { name: string; type: string; text?: string; size?: number }[]
) {
	await noteText(page).evaluate((el, files) => {
		const dt = new DataTransfer();
		for (const { name, type, text, size } of files)
			dt.items.add(new File([text ?? new Uint8Array(size ?? 0)], name, { type }));
		const init = { bubbles: true, cancelable: true, clipboardData: dt };
		el.dispatchEvent(new ClipboardEvent('paste', init));
	}, files);
}

/** Pastes pictures into something, as a screenshot pasted is. */
export async function pasteIn(target: Locator, ...names: string[]) {
	const data = pngBuffer(40, 30).toString('base64');
	await target.evaluate(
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
/** The same into the open note. */
export const paste = (page: Page, ...names: string[]) => pasteIn(noteText(page), ...names);
export const picture = (page: Page, name: string) => noteText(page).getByRole('img', { name });
/** The picture itself is there, and no broken image. */
export async function shows(page: Page, name: string, width = 40) {
	await expect(picture(page, name)).toBeVisible();
	await expect
		.poll(() => picture(page, name).evaluate((i: HTMLImageElement) => i.naturalWidth))
		.toBe(width);
}
/** The note's own files on the server, by name. */
export const files = async (page: Page, ws: string) => {
	const res = await page.context().request.get(`/api/v1/notebooks/${ws}/note-attachments`);
	return ((await res.json()).items as { filename: string }[]).map((f) => f.filename).sort();
};

/** How the uploads of a page's device go: held until let through, or answered otherwise. */
export async function uploads(page: Page) {
	const context = page.context();
	const seen: string[] = [];
	let act: (route: Route) => Promise<void> = (route) => route.continue();
	await context.route('**/api/v1/notebooks/*/notes/*/attachments*', async (route) => {
		seen.push(/filename="([^"]+)"/.exec(route.request().postDataBuffer()!.toString('latin1'))![1]);
		await act(route);
	});
	return {
		seen,
		/** From now on. */
		as: (how: typeof act) => void (act = how),
		/** Holds what comes until it is told to go. */
		hold: () => {
			let go = () => {};
			const gone = new Promise<void>((done) => (go = done));
			act = (route) => gone.then(() => route.continue());
			return () => {
				act = (route) => route.continue();
				go();
			};
		}
	};
}
/** How many pictures wait on this device, whoever's they are. */
export const waitingHere = (page: Page) =>
	page.evaluate(
		() =>
			new Promise<number>((done) => {
				const open = indexedDB.open('preston');
				open.onsuccess = () => {
					const db = open.result;
					const count = db.transaction('pictures').objectStore('pictures').count();
					count.onsuccess = () => {
						db.close();
						done(count.result);
					};
				};
			})
	);
/** What stands where a picture is not. */
export const instead = (page: Page) => noteText(page).locator('.picture-words');

type Held = { held?: ((ok: boolean) => void)[] };
/** Holds the reading of each file until it is let go, by its number; or has it fail. */
export async function holdFiles(page: Page) {
	await page.evaluate(() => {
		const held: ((ok: boolean) => void)[] = ((window as Held).held = []);
		const read = File.prototype.arrayBuffer;
		File.prototype.arrayBuffer = async function () {
			if (await new Promise<boolean>((go) => held.push(go))) return read.call(this);
			throw new DOMException('The file could not be read', 'NotReadableError');
		};
	});
	return {
		begun: (n: number) =>
			expect.poll(() => page.evaluate(() => (window as Held).held!.length)).toBe(n),
		/** Its number, in the order they were begun. */
		letGo: (i: number, ok = true) =>
			page.evaluate(([i, ok]) => (window as Held).held![i as number](ok as boolean), [i, ok])
	};
}
