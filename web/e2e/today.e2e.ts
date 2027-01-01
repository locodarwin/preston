// Daily notes: today's is one key away and is made by the first letter, an untouched day
// leaves nothing, and two devices that are apart make one note for a day.
import { expect, test, type Browser, type BrowserContext, type Page } from './test';
import { axe } from './axe';
import {
	anotherDevice,
	apiCall,
	controlled,
	held,
	make,
	newMember,
	newPerson,
	SIGNED_OUT,
	synced
} from './helpers';

const onPhone = (page: Page) => (page.viewportSize()?.width ?? 1280) <= 720;
const text = (page: Page) => page.locator('.notes .doc-body[contenteditable="true"]:visible');
const title = (page: Page) => page.getByRole('textbox', { name: 'Title' });
const days = (page: Page) => page.getByRole('list', { name: 'Days' }).getByRole('link');
const turn = (page: Page, to: string) =>
	page.getByRole('group', { name: 'Go to another day' }).getByRole('button', { name: to });

async function someone(browser: Browser) {
	const made = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ines');
	await synced(made.page);
	return { ...made, ws: made.notebook.id };
}
/** Goes to today as people do: with D, or on a phone by its row. */
async function today(page: Page) {
	if (onPhone(page)) {
		await page.goto('/');
		await page.getByRole('link', { name: 'Today' }).tap();
	} else {
		// The app has to be there to hear the key.
		await expect(page.getByRole('heading', { level: 1 }).first()).toBeAttached();
		await page.keyboard.press('d');
	}
	await expect(text(page)).toBeVisible();
}
const list = async (page: Page) => {
	if (onPhone(page)) await page.getByRole('button', { name: 'Show the list of notes' }).tap();
	return days(page);
};
async function offline(context: BrowserContext, on: boolean) {
	await context.setOffline(on);
	for (const p of context.pages())
		await p.evaluate((on) => window.dispatchEvent(new Event(on ? 'offline' : 'online')), on);
}
interface Kept {
	id: string;
	name: string;
	title: string;
	body: string;
	day: string | null;
	tags: string[];
	subnotebook_id: string | null;
}
/** What the server has, whether or not the page can reach it. */
async function kept(page: Page, ws: string, what = 'notes'): Promise<Kept[]> {
	const res = await page.context().request.get(`/api/v1/notebooks/${ws}/${what}`);
	expect(res.status()).toBe(200);
	const body = await res.json();
	return body.items ?? body;
}
/** A day as the person sees it, so many days from today, and as it is kept. */
const dayAt = (page: Page, by = 0, years = 0) =>
	page.evaluate(
		([by, years]) => {
			const d = new Date();
			d.setHours(12);
			d.setDate(d.getDate() + by);
			d.setFullYear(d.getFullYear() + years);
			const two = (n: number) => String(n).padStart(2, '0');
			const isThisYear = d.getFullYear() === new Date().getFullYear();
			const name = d.toLocaleDateString(undefined, {
				...{ weekday: 'long', month: 'long', day: 'numeric' },
				...(isThisYear ? {} : { year: 'numeric' })
			} as Intl.DateTimeFormatOptions);
			return { name, day: `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}` };
		},
		[by, years]
	);

test("D opens today's note, which the first letter makes", async ({ browser }) => {
	const { page, ws } = await someone(browser);
	const { name, day } = await dayAt(page);
	await today(page);
	await expect(page).toHaveTitle('Today · Preston');
	await expect(title(page)).toHaveAttribute('placeholder', name);
	expect((await held(page)).outbox).toBe(0);
	// Gone from and come back to, it has left nothing.
	await page.goto('/');
	await synced(page);
	expect(await kept(page, ws)).toEqual([]);
	expect(await kept(page, ws, 'subnotebooks')).toEqual([]);

	await today(page);
	await text(page).click();
	await page.keyboard.type('Frost on the car.');
	await synced(page);
	await expect
		.poll(async () => (await kept(page, ws)).map((n) => n.body.trim()))
		.toEqual(['Frost on the car.']);
	const [note] = await kept(page, ws);
	expect(note).toMatchObject({ day, title: '' });
	expect(note.name).toContain(day.slice(0, 4));
	const [sub] = await kept(page, ws, 'subnotebooks');
	expect(sub).toMatchObject({ id: note.subnotebook_id, name: 'Daily notes' });
	await expect(await list(page)).toHaveText([name]);
	// It has its row at the left, and none among the subnotebooks.
	await page.goto('/');
	await expect(page.getByRole('link', { name: 'Daily notes' })).toHaveCount(0);

	// The days before, and back.
	await today(page);
	await expect(text(page)).toHaveText('Frost on the car.');
	await expect(turn(page, 'Next')).toBeDisabled();
	await turn(page, 'Earlier').click();
	const before = await dayAt(page, -1);
	await expect(title(page)).toHaveAttribute('placeholder', before.name);
	await expect(text(page)).toHaveText('');
	await text(page).click();
	await page.keyboard.type('Late, about yesterday.');
	await turn(page, 'Next').click();
	await expect(text(page)).toHaveText('Frost on the car.');
	// On the first of January the day before has its year, and is short to fit its row.
	const { day: was } = before;
	const row = await page.evaluate(
		(d) =>
			new Date(`${d}T12:00`).toLocaleDateString(undefined, {
				...{ weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }
			} as Intl.DateTimeFormatOptions),
		was
	);
	const isSameYear = was.slice(0, 4) === day.slice(0, 4);
	const beforeInList = isSameYear ? before.name : row;
	await expect(await list(page)).toHaveText([name, beforeInList]);
	await axe(page);

	// Its title is the day until there is another, and again once that is taken out.
	await days(page).first().click();
	await title(page).fill('First frost');
	await title(page).blur();
	await expect(await list(page)).toHaveText([/^\s*First frost/, beforeInList]);
	await days(page).first().click();
	await title(page).fill('');
	await title(page).blur();
	await expect(title(page)).toHaveAttribute('placeholder', name);
	await synced(page);
	await expect.poll(async () => (await kept(page, ws)).map((n) => n.title)).toEqual(['', '']);
	// A link made for any note finds it.
	await page.goto(`/notes?note=${note.id}`);
	await expect(page).toHaveURL((u) => u.pathname === '/today');
	await expect(text(page)).toHaveText('Frost on the car.');
});

test('a day that two devices write in while both are offline is one note, with all the words', async ({
	browser
}) => {
	test.slow();
	const { page, context, ws } = await someone(browser);
	const { page: page2, other } = await anotherDevice(context);
	await page2.goto('/');
	await synced(page2);
	const template = await make(page, ws, 'note-templates', {
		name: 'Day',
		body: '## Done\n\n## Next',
		tags: ['journal']
	});
	await apiCall(page, 'PATCH', '/me/settings/preferences', { dailyTemplates: { [ws]: template } });
	for (const p of [page, page2]) {
		await p.goto('/today');
		await expect(text(p)).toContainText('Next');
		await controlled(p);
		await synced(p);
	}
	expect(await kept(page, ws)).toEqual([]);
	await offline(context, true);
	await offline(other, true);
	await text(page).locator('h2').first().click();
	await page.keyboard.press('End');
	await page.keyboard.press('Enter');
	await page.keyboard.type('Wrote to Lisbon.');
	await text(page2).locator('h2').last().click();
	await page2.keyboard.press('End');
	await page2.keyboard.type(' week');
	await page2.keyboard.press('Enter');
	await page2.keyboard.type('Ring the dentist.');
	for (const p of [page, page2])
		await expect.poll(async () => (await held(p)).outbox).toBeGreaterThan(0);
	await offline(context, false);
	await offline(other, false);
	const all = ['Done', 'Wrote to Lisbon.', 'Next week', 'Ring the dentist.'];
	for (const p of [page, page2]) {
		await expect
			.poll(() =>
				text(p).evaluate((el) => [...el.children].map((c) => c.textContent).filter(Boolean))
			)
			.toEqual(all);
		await synced(p);
	}
	const notes = await kept(page, ws);
	expect(notes).toHaveLength(1);
	expect(notes[0].tags).toEqual(['journal']);
	expect(await kept(page, ws, 'subnotebooks')).toHaveLength(1);
});

test('a template for new days shows, and is no writing; what is put on a day keeps it', async ({
	browser
}) => {
	const { page, ws } = await someone(browser);
	await make(page, ws, 'note-templates', {
		name: 'Journal',
		body: '## Done',
		tags: ['journal'],
		fields: [{ id: 'mood', name: 'Mood', kind: 'short_text' }]
	});
	await page.goto('/today?day=list');
	await page.getByRole('button', { name: 'More for daily notes' }).click();
	await page.getByRole('menuitem', { name: 'Template for new days' }).click();
	await page.getByRole('menuitemcheckbox', { name: 'Journal' }).click();
	await today(page);
	await expect(text(page)).toHaveText('Done');
	await expect(page.getByRole('textbox', { name: 'Mood' })).toBeVisible();
	// Written in and emptied again to what the template gave.
	await text(page).click();
	await page.keyboard.press('Control+End');
	await page.keyboard.type('x');
	await synced(page);
	await expect.poll(async () => (await kept(page, ws)).length).toBe(1);
	await page.keyboard.press('Backspace');
	await expect(text(page)).toHaveText('Done');
	await turn(page, 'Earlier').click();
	await expect(turn(page, 'Next')).toBeEnabled();
	await synced(page);
	await expect.poll(async () => (await kept(page, ws)).length).toBe(0);
	expect(await kept(page, ws, 'trash')).toEqual([]);

	// A field filled in is something, by itself, and the text the template gave stays with it.
	await today(page);
	await page.getByRole('textbox', { name: 'Mood' }).fill('Good');
	await page.getByRole('textbox', { name: 'Mood' }).blur();
	await page.goto('/');
	await synced(page);
	await expect
		.poll(async () => (await kept(page, ws)).map((n) => n.body.trim()))
		.toEqual(['## Done']);
	const fields = (await kept(page, ws, 'note-fields')) as unknown as { value: string }[];
	expect(fields.map((f) => f.value)).toEqual(['Good']);
});

test('a day in the trash is not made again, and comes back with Restore', async ({ browser }) => {
	const { page, ws } = await someone(browser);
	const { day, name } = await dayAt(page);
	const id = await make(page, ws, 'notes', { day, body: 'Snow all day.' });
	await synced(page);
	await today(page);
	await expect(text(page)).toHaveText('Snow all day.');
	await apiCall(page, 'DELETE', `/notebooks/${ws}/notes/${id}`);
	await expect(page.getByText(`The note for ${name} is in the trash`)).toBeVisible();
	await page.getByRole('button', { name: 'Restore' }).click();
	await expect(text(page)).toHaveText('Snow all day.');
	// The subnotebook too: no second one is made while it is there.
	const [sub] = await kept(page, ws, 'subnotebooks');
	await synced(page);
	await apiCall(page, 'DELETE', `/notebooks/${ws}/subnotebooks/${sub.id}`);
	await expect(page.getByText('Daily notes is in the trash')).toBeVisible();
	await page.getByRole('button', { name: 'Restore' }).click();
	await expect(text(page)).toHaveText('Snow all day.');
	await synced(page);
	expect(await kept(page, ws, 'subnotebooks')).toHaveLength(1);
});

test('on this day shows the same date in earlier years, folded', async ({ browser }) => {
	const { page, ws } = await someone(browser);
	const last = await dayAt(page, 0, -1);
	const other = await dayAt(page, -1, -1);
	await make(page, ws, 'notes', { day: last.day, body: 'A year ago.' });
	await make(page, ws, 'notes', { day: other.day, body: 'The day before that.' });
	await page.goto('/');
	await synced(page);
	await today(page);
	const fold = page.locator('details', { hasText: 'On this day' });
	await expect(fold).toBeVisible();
	await expect(fold.getByRole('link')).toBeHidden();
	await fold.locator('summary').click();
	await expect(fold.getByRole('link')).toHaveText([last.name]);
	await fold.getByRole('link').click();
	await expect(text(page)).toHaveText('A year ago.');
	// Its own year has nothing earlier.
	await expect(fold).toHaveCount(0);
});

test('at midnight an untouched day becomes the new one, and one written in stays', async ({
	browser
}) => {
	const { page, context } = await someone(browser);
	await page.goto('/today');
	await expect(text(page)).toBeVisible();
	await controlled(page);
	await page.clock.install();
	await page.goto('/today');
	await expect(text(page)).toBeVisible();
	// Offline, the device's clock is what there is to go by.
	await offline(context, true);
	const day = 24 * 3600_000;
	// Each is named on the day itself: from the year before, its name has the year.
	await expect(title(page)).toHaveAttribute('placeholder', (await dayAt(page)).name);
	await page.clock.fastForward(day);
	const tomorrow = await dayAt(page);
	await expect(title(page)).toHaveAttribute('placeholder', tomorrow.name);
	await text(page).click();
	await page.keyboard.type('Up late.');
	await page.clock.fastForward(day);
	await expect(page).toHaveURL((u) => u.searchParams.get('day') === tomorrow.day);
	await expect(text(page)).toHaveText('Up late.');
	await page.keyboard.type(' Still here.');
	await page.clock.runFor(1000);
	await expect(text(page)).toHaveText('Up late. Still here.');
	await turn(page, 'Today').click();
	await expect(title(page)).toHaveAttribute('placeholder', (await dayAt(page)).name);
	await expect(text(page)).toHaveText('');
});

test('a day whose note went out of sight is written in again, in a new one', async ({
	browser
}) => {
	const { page: owner } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Owen');
	const { page, notebook } = await newMember(owner, () => browser.newContext(SIGNED_OUT), 'Ines');
	const ws = notebook.id;
	const shared = await make(owner, ws, 'subnotebooks', { name: 'House', sort_key: 'a0' });
	await page.goto('/today?day=2026-03-02');
	await text(page).click();
	await page.keyboard.type('For the house.');
	await synced(page);
	await expect.poll(async () => (await kept(page, ws)).length).toBe(1);
	const [first] = await kept(page, ws);
	// It is moved to a shared subnotebook, which its owner makes private.
	const at = `/notebooks/${ws}`;
	expect(
		(await apiCall(page, 'PATCH', `${at}/notes/${first.id}`, { subnotebook_id: shared })).status
	).toBe(200);
	expect(
		(await apiCall(owner, 'PUT', `${at}/subnotebooks/${shared}/private`, { private: true })).status
	).toBe(204);
	await expect(text(page)).toHaveText('');

	const words = 'This day goes on without a word about the other.';
	await text(page).click();
	await page.keyboard.type(words, { delay: 30 });
	await expect(text(page)).toHaveText(words);
	await synced(page);
	await expect.poll(async () => (await kept(page, ws)).map((n) => n.body.trim())).toEqual([words]);
	const [next] = await kept(page, ws);
	expect(next).toMatchObject({ day: '2026-03-02' });
	expect(next.id).not.toBe(first.id);
	const { body: left } = await apiCall(owner, 'GET', `${at}/notes/${first.id}`);
	expect(left.body.trim()).toBe('For the house.');
	await page.reload();
	await expect(text(page)).toHaveText(words);
	await page.goto('/recovered');
	await expect(page.getByText('No recovered text')).toBeVisible();
});

test('a note put under an untouched day, which another device let go of, is under it', async ({
	browser
}) => {
	const { page, ws, context } = await someone(browser);
	await page.goto('/today?day=2026-03-02');
	await text(page).click();
	await page.keyboard.type('x');
	await expect.poll(async () => (await kept(page, ws)).map((n) => n.body.trim())).toEqual(['x']);
	const [{ id }] = await kept(page, ws);
	const { page: away, other } = await anotherDevice(context);
	await away.goto('/today?day=2026-03-02');
	await expect(text(away)).toHaveText('x');
	await synced(away);
	await away.getByRole('button', { name: 'More for this note' }).click();
	await away
		.getByRole('button', { name: 'New note under this one' })
		.or(away.getByRole('menuitem', { name: 'New note under this one' }))
		.click();
	const making = away.getByRole('dialog', { name: 'New note' });
	await expect(making.getByLabel('Title')).toBeVisible();
	await offline(other, true);
	// Emptied and left, there is nothing on it: it goes.
	await page.keyboard.press('Backspace');
	await expect(text(page)).toHaveText('');
	await turn(page, 'Earlier').click();
	await expect.poll(async () => (await kept(page, ws)).length).toBe(0);
	await making.getByLabel('Title').fill('What came of it');
	await making.getByRole('button', { name: 'Create note' }).click();
	await expect(making).toHaveCount(0);
	await offline(other, false);
	await expect
		.poll(async () => (await kept(page, ws)).map((n) => n.id === id || n.title).sort())
		.toEqual(['What came of it', true].sort());
	await page.goto('/today?day=2026-03-02');
	await synced(page);
	await expect(page.getByText('is in the trash')).toHaveCount(0);
});
