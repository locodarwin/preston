import { expect, test, type Browser, type Page } from '@playwright/test';
import {
	apiCall,
	linkFromEmail,
	make,
	makeNote,
	makeSubnotebook,
	newMember,
	OWNER,
	SIGNED_OUT,
	startThread
} from './helpers';
import { axe } from './axe';

// Comments on pages: who can be named and mentioned, and what a comment can
// link to and hold.
test.use({ storageState: OWNER });
test.skip(({ isMobile }) => isMobile, 'phone.e2e.ts has the comments of a phone');

/** The box a new thread on the whole page is written in. */
const box = (page: Page) => page.getByLabel('Your comment on the note');
const list = (page: Page, name: string) => page.getByRole('listbox', { name });
const comments = (page: Page) => page.getByRole('article', { name: 'Comments on the note' });
const send = (page: Page) =>
	page
		.getByRole('form', { name: 'New comment' })
		.getByRole('button', { name: 'Comment', exact: true })
		.click();

/** Opens a page with its comments beside it. */
async function open(page: Page, url: string) {
	await page.goto(url);
	await show(page);
}

async function show(page: Page) {
	const button = page.getByRole('button', { name: /^Comments on this page/ });
	await expect(button).toBeVisible();
	if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
	await expect(page.getByRole('button', { name: 'Comment on the note' }).first()).toBeVisible();
}

/** Begins a thread on the whole page. */
async function begin(page: Page) {
	await page.getByRole('button', { name: 'Comment on the note' }).first().click();
	await expect(box(page)).toBeFocused();
}

const bodies = async (page: Page, ws: string) =>
	(await apiCall(page, 'GET', `/notebooks/${ws}/note-comments`)).body.items.map(
		(c: { body: string }) => c.body
	) as string[];

/**
 * A shared notebook with a member, a guest given the Garden subnotebook, and a
 * guest given only another subnotebook; and a page of the Garden's.
 */
async function team(page: Page, browser: Browser) {
	const context = () => browser.newContext(SIGNED_OUT);
	const { page: gus, notebook } = await newMember(page, context, 'Gus', 'guest');
	const ws = notebook.id;
	const join = async (name: string, role: string) => {
		const email = `${name.toLowerCase()}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
		const inv = await apiCall(page, 'POST', `/notebooks/${ws}/invites`, { email, role });
		expect(inv.status).toBe(201);
		const own = await (await context()).newPage();
		await own.goto(await linkFromEmail(email));
		await own.getByLabel('Your name').fill(name);
		await own.getByRole('button', { name: /^Join/ }).click();
		await expect(
			own.getByRole('heading', { level: 1, name: 'Notebook', exact: true })
		).toBeVisible();
		return own;
	};
	const mo = await join('Mo', 'member');
	const lou = await join('Lou', 'guest');
	const { id: subnotebook, sections } = await makeSubnotebook(page, ws, { name: 'Garden' }, [
		{ title: 'Paint the shed' }
	]);
	const { id: other, sections: hidden } = await makeSubnotebook(
		page,
		ws,
		{ name: 'Elsewhere', sort_key: 'a1' },
		[{ title: 'Secret plans' }]
	);
	const beds = await makeNote(page, ws, { title: 'Beds', subnotebook_id: subnotebook });
	const share = async (p: string, who: Page) => {
		const id = (await apiCall(who, 'GET', '/me')).body.id as string;
		const put = await apiCall(page, 'PUT', `/notebooks/${ws}/subnotebooks/${p}/guests/${id}`);
		expect(put.status).toBeLessThan(300);
	};
	await share(subnotebook, gus);
	await share(other, lou);
	return {
		ws,
		subnotebook,
		beds,
		scene: sections[0]!,
		hidden: `/subnotebooks/${other}?section=${hidden[0]}`,
		gus,
		mo,
		url: `/subnotebooks/${subnotebook}?ws=${ws}&tab=bible&note=${beds}`
	};
}

test('a guest sees who commented, and can mention who can reach the note', async ({
	page,
	browser
}) => {
	const { url, gus, mo } = await team(page, browser);
	const ownerName = (await apiCall(page, 'GET', '/me')).body.name as string;

	await open(mo, url);
	await begin(mo);
	await mo.keyboard.type('Looks good to me');
	await send(mo);

	await open(gus, url);
	await expect(comments(gus).getByText('Looks good to me')).toBeVisible();
	await expect(comments(gus).getByText('Mo', { exact: true })).toBeVisible();
	await expect(comments(gus).getByText('Someone')).toHaveCount(0);

	// The guest's list holds the members, and not a guest of another subnotebook.
	await begin(gus);
	await gus.keyboard.type('@');
	const people = list(gus, 'People to mention');
	await expect(people.getByRole('option', { name: 'Mo' })).toBeVisible();
	await expect(people.getByRole('option', { name: ownerName })).toBeVisible();
	await expect(people.getByRole('option', { name: 'Lou' })).toHaveCount(0);
	await expect(people.getByRole('option', { name: 'Gus' })).toHaveCount(0);
	await axe(gus);

	// A name nobody with access has says so, rather than looking like it worked.
	await gus.keyboard.type('Lou');
	await expect(
		gus.locator('p', { hasText: 'Nobody with access to this has that name.' })
	).toBeVisible();

	// A guest's own mention reaches the member.
	await box(gus).fill('');
	await box(gus).pressSequentially('@Mo');
	await people.getByRole('option', { name: 'Mo' }).click();
	await gus.keyboard.type('what do you think?');
	await send(gus);
	await expect(mo.getByRole('button', { name: /^Notifications, \d+ unread/ })).toBeVisible();
});

test('a member can mention a guest the subnotebook is shared with, who is told', async ({
	page,
	browser
}) => {
	const { url, gus, mo } = await team(page, browser);
	await open(mo, url);
	await begin(mo);
	await mo.keyboard.type('@');
	const people = list(mo, 'People to mention');
	await expect(people.getByRole('option', { name: 'Gus' })).toBeVisible();
	await expect(people.getByRole('option', { name: 'Lou' })).toHaveCount(0);

	await mo.keyboard.type('Gu');
	await people.getByRole('option', { name: 'Gus' }).click();
	await mo.keyboard.type('can you check this?');
	await send(mo);

	const bell = gus.getByRole('button', { name: 'Notifications, 1 unread' });
	await expect(bell).toBeVisible();
	await bell.click();
	await expect(gus.getByRole('dialog', { name: 'Notifications' })).toContainText(
		'Mo mentioned you in Beds'
	);
});

test('a guest gets no addresses', async ({ page, browser }) => {
	const { ws, gus } = await team(page, browser);
	const people = await apiCall(gus, 'GET', `/notebooks/${ws}/people`);
	expect(people.status).toBe(200);
	expect(JSON.stringify(people.body)).not.toContain('@');
	expect((await apiCall(gus, 'GET', `/notebooks/${ws}/members`)).status).toBe(403);
});

test('a pasted address becomes a link, and punctuation stays out of it', async ({
	page,
	browser
}) => {
	const { ws, url, beds, mo } = await team(page, browser);
	await open(mo, url);
	await begin(mo);
	await box(mo).fill('See https://example.com/a?b=1, or (http://example.org/x).');
	await send(mo);
	const first = comments(mo).getByRole('link', { name: 'https://example.com/a?b=1' });
	await expect(first).toHaveAttribute('href', 'https://example.com/a?b=1');
	await expect(first).toHaveAttribute('target', '_blank');
	await expect(first).toHaveAttribute('rel', /noopener/);
	await expect(comments(mo).getByRole('link', { name: 'http://example.org/x' })).toHaveAttribute(
		'href',
		'http://example.org/x'
	);
	// A path that the browser would take to another site goes there, in a new tab.
	await startThread(mo, ws, beds, 'Not ours: [away](/\\evil.example/x)');
	const off = comments(mo).getByRole('link', { name: 'away' });
	await expect(off).toHaveAttribute('href', 'http://evil.example/x');
	await expect(off).toHaveAttribute('target', '_blank');
	// Anything but a web address stays as words.
	await begin(mo);
	await box(mo).fill('Not a link: javascript:alert(1) or ftp://example.com');
	await send(mo);
	await expect(comments(mo).getByText('javascript:alert(1)')).toBeVisible();
	await expect(comments(mo).getByRole('link', { name: /javascript|ftp/ })).toHaveCount(0);
});

test('an address of this Preston opens in the app, in the same tab', async ({ page, browser }) => {
	const { ws, subnotebook, url, scene, mo } = await team(page, browser);
	const plan = await makeNote(page, ws, { title: 'The plan', subnotebook_id: subnotebook });
	await open(mo, url);
	// Pasted as it was copied from the address bar.
	const origin = new URL(mo.url()).origin;
	const toPage = `${origin}/subnotebooks/${subnotebook}?tab=bible&note=${plan}`;
	const toScene = `${origin}/subnotebooks/${subnotebook}?section=${scene}`;
	await begin(mo);
	await box(mo).fill(`The plan: ${toPage} then ${toScene}.`);
	await send(mo);

	const link = comments(mo).getByRole('link', { name: toPage });
	await expect(link).toHaveAttribute('href', toPage);
	await expect(link).not.toHaveAttribute('target');
	await link.click();
	await expect(mo).toHaveURL(toPage);
	await expect(mo.getByLabel('Note title')).toHaveValue('The plan');

	await open(mo, url);
	await comments(mo).getByRole('link', { name: toScene }).click();
	await expect(
		mo.getByRole('treeitem', { name: /^Paint the shed, /, selected: true })
	).toBeVisible();
	expect(mo.context().pages()).toHaveLength(1);
});

test('/section refers to a section, follows its title, and opens it', async ({ page, browser }) => {
	const { ws, subnotebook, url, scene, mo } = await team(page, browser);
	await open(mo, url);
	await begin(mo);
	await mo.keyboard.type('/');
	// At the start of a line, the blocks a comment may hold come after the two commands.
	await expect(list(mo, 'Commands').getByRole('option')).toHaveText([
		'/section: Refer to a section',
		'/page: Refer to a note',
		'Heading',
		'Bulleted list',
		'Numbered list',
		'Checklist',
		'Code block',
		'Quote'
	]);
	await mo.keyboard.press('Enter');
	await expect(box(mo)).toHaveText(/^\/section\s$/);
	await mo.keyboard.type('Paint');
	await list(mo, 'Sections')
		.getByRole('option', { name: /Paint the shed/ })
		.click();
	await expect(box(mo).getByRole('link', { name: 'Paint the shed' })).toBeVisible();
	await mo.keyboard.type('comes first');
	await send(mo);
	await expect(comments(mo).getByRole('link', { name: 'Paint the shed' })).toBeVisible();

	// Stored without the title, which only those who can open it see, and the
	// box shows it the same way when edited.
	await expect
		.poll(() => bodies(mo, ws))
		.toContain(`[section](/subnotebooks/${subnotebook}?section=${scene}) comes first`);
	await comments(mo).getByRole('button', { name: 'Edit' }).click();
	const edit = mo.getByLabel('Edit comment');
	await expect(edit).toHaveText('Paint the shed comes first');
	await comments(mo).getByRole('button', { name: 'Cancel' }).click();

	// A renamed section shows its new title.
	const renamed = await apiCall(page, 'PATCH', `/notebooks/${ws}/sections/${scene}`, {
		title: 'Paint the barn'
	});
	expect(renamed.status).toBeLessThan(300);
	await comments(mo).getByRole('link', { name: 'Paint the barn' }).click();
	await expect(mo).toHaveURL(new RegExp(`section=${scene}`));
});

test('a reference someone cannot open does not show its name', async ({ page, browser }) => {
	const { ws, url, beds, hidden, gus, mo } = await team(page, browser);
	await startThread(mo, ws, beds, `Waiting on [Secret plans](${hidden})`);
	await open(gus, url);
	await expect(comments(gus).getByText('Waiting on')).toBeVisible();
	await expect(comments(gus)).toContainText('a section');
	await expect(comments(gus)).not.toContainText('Secret plans');
});

test('/page refers to a page or a heading of one, and goes there', async ({ page, browser }) => {
	const { ws, subnotebook, url, mo } = await team(page, browser);
	const filler = Array.from({ length: 60 }, (_, i) => `Line ${i}`).join('\n\n');
	await makeNote(page, ws, {
		subnotebook_id: subnotebook,
		title: 'Planting guide',
		body: `# Soil\n\n${filler}\n\n## When to water\n\nMornings.`
	});
	await open(mo, url);
	await begin(mo);
	await mo.keyboard.type('/page Plant');
	await list(mo, 'Notes')
		.getByRole('option', { name: /Planting guide/ })
		.click();
	const headings = list(mo, 'Headings');
	await expect(headings.getByRole('option')).toHaveText([
		'The whole note',
		'Soil',
		'When to water'
	]);
	await headings.getByRole('option', { name: 'When to water' }).click();
	await expect(box(mo).getByRole('link')).toHaveText('Planting guide › When to water');
	await send(mo);

	const link = comments(mo).getByRole('link', { name: 'Planting guide › When to water' });
	await expect(link).toHaveAttribute('href', /#when-to-water$/);
	await link.click();
	await expect(mo).toHaveURL(/#when-to-water$/);
	await expect(mo.getByRole('heading', { name: 'When to water' })).toBeInViewport();
});

test('an admin can delete what someone else wrote, and take that back', async ({
	page,
	browser
}) => {
	const { ws, url, beds, mo, gus } = await team(page, browser);
	await startThread(gus, ws, beds, 'Delete me if you must');

	// A member has no such button on a guest's comment.
	await open(mo, url);
	await expect(comments(mo)).toContainText('Delete me if you must');
	await expect(comments(mo).getByRole('button', { name: 'Delete' })).toHaveCount(0);

	await open(page, url);
	await comments(page).getByRole('button', { name: 'Delete' }).click();
	await expect(page.getByText('Delete me if you must')).toHaveCount(0);
	await page.getByRole('button', { name: 'Undo', exact: true }).click();
	await expect(comments(page)).toContainText('Delete me if you must');
});

/** A page of the owner's own, in a notebook of its own, its comments open. */
async function ownPage(page: Page) {
	await page.goto('/');
	const ws = (await apiCall(page, 'POST', '/notebooks', { name: `Markdown ${Date.now()}` })).body
		.id as string;
	const subnotebook = await make(page, ws, 'subnotebooks', { type: 'novel', name: 'Kitchen' });
	const id = await makeNote(page, ws, { title: 'Tiles', subnotebook_id: subnotebook });
	await open(page, `/subnotebooks/${subnotebook}?ws=${ws}&tab=bible&note=${id}`);
	await begin(page);
	return { ws };
}

test('a comment takes Markdown, typed or from the formatting bar, and shows it', async ({
	page
}) => {
	const { ws } = await ownPage(page);
	// Typed as Markdown, each turns into what it makes.
	await page.keyboard.type('## Plan');
	await page.keyboard.press('Enter');
	await page.keyboard.type('Buy soil now');
	await page.keyboard.press('Enter');
	await page.keyboard.type('1. first');
	await page.keyboard.press('Enter');
	await page.keyboard.type('second');
	await page.keyboard.press('Enter');
	await page.keyboard.press('Enter');
	await page.keyboard.type('[ ] water');
	await page.keyboard.press('Enter');
	await page.keyboard.press('Enter');
	await page.keyboard.type('> *quiet words*');
	await page.keyboard.press('Enter');
	await page.keyboard.press('Enter');
	await page.keyboard.type('``` let a = 1');
	// From the bar over a word: bold, and the typing goes on where it was.
	await box(page)
		.getByText('Buy soil now')
		.dblclick({ position: { x: 40, y: 8 } });
	const bar = page.getByRole('toolbar', { name: 'Formatting' });
	await expect(bar).toBeVisible();
	await expect(bar.getByRole('button', { name: 'Font' })).toHaveCount(0);
	for (const name of ['Bulleted list', 'Numbered list', 'Checklist', 'Quote', 'Code block'])
		await expect(bar.getByRole('button', { name })).toBeVisible();
	await bar.getByRole('button', { name: 'Bold' }).click();
	await expect(bar.getByRole('button', { name: 'Bold' })).toHaveAttribute('aria-pressed', 'true');
	await page.keyboard.press('End');
	await page.keyboard.type(', please');
	await send(page);

	const comment = comments(page).getByRole('list').first().locator(':scope > li');
	await expect(comment.getByRole('heading', { level: 2, name: 'Plan' })).toBeVisible();
	await expect(comment.locator('.comment-text strong')).toHaveText('soil');
	await expect(comment.locator('.comment-text > p')).toHaveText('Buy soil now, please');
	await expect(comment.locator('ol > li')).toHaveText(['first', 'second']);
	await expect(comment.getByRole('checkbox', { name: 'water' })).not.toBeChecked();
	await expect(comment.locator('blockquote em')).toHaveText('quiet words');
	await expect(comment.locator('pre code')).toHaveText('let a = 1');
	await axe(page);

	await expect
		.poll(async () => (await bodies(page, ws))[0] ?? '')
		.toBe(
			'## Plan\n\nBuy **soil** now, please\n\n1. first\n2. second\n\n- [ ] water\n\n> *quiet words*\n\n```\nlet a = 1\n```'
		);

	// Its author ticks a box: an edit of the comment, there after a reload.
	await comment.getByRole('checkbox', { name: 'water' }).check();
	await expect.poll(async () => (await bodies(page, ws))[0] ?? '').toContain('- [x] water');
	await expect(comment).toContainText('edited');
	await page.reload();
	await show(page);
	await expect(comment.getByRole('checkbox', { name: 'water' })).toBeChecked();
});

test('only who may change a comment ticks its boxes, and old comments show as they were', async ({
	page,
	browser
}) => {
	const { ws, url, beds, mo } = await team(page, browser);
	const thread = await startThread(mo, ws, beds, '- [ ] water\n- [x] weed');
	const plainText = 'Line one\nLine two\n<b>not bold</b> and *this*';
	await make(mo, ws, 'note-comments', { note_id: beds, thread_id: thread, body: plainText });
	await open(page, url);
	const rows = (p: Page) => comments(p).getByRole('list').first().locator(':scope > li');
	// Someone else (an owner, even) sees the boxes, but cannot tick them.
	await expect(comments(page).getByRole('checkbox', { name: 'water' })).toBeDisabled();
	await expect(comments(page).getByRole('checkbox', { name: 'weed' })).toBeChecked();
	// A line break is a line break, and HTML is only the words typed.
	const old = rows(page).nth(1);
	await expect(old.locator('p br')).toHaveCount(2);
	await expect(old).toContainText('<b>not bold</b> and this');
	await expect(old.locator('b')).toHaveCount(0);
	await expect(old.locator('em')).toHaveText('this');

	await open(mo, url);
	await expect(comments(mo).getByRole('checkbox', { name: 'water' })).toBeEnabled();
	await comments(mo).getByRole('checkbox', { name: 'water' }).check();
	await expect(comments(page).getByRole('checkbox', { name: 'water' })).toBeChecked();

	// An old comment saved with nothing changed is not written again, nor marked edited.
	const plain = rows(mo).nth(1);
	await plain.getByRole('button', { name: 'Edit' }).click();
	await expect(mo.getByLabel('Edit comment')).toContainText('not bold');
	await plain.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(plain).toContainText('<b>not bold</b> and this');
	await expect(plain.locator('.meta')).not.toContainText('edited');
	expect(await bodies(mo, ws)).toContain(plainText);
});

test('the / menu shows every item, in the window', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 600 });
	await ownPage(page);
	await page.keyboard.type('/');
	const menu = list(page, 'Commands');
	const options = menu.getByRole('option');
	await expect(options).toHaveCount(8);
	for (const option of await options.all()) await expect(option).toBeInViewport({ ratio: 1 });
	// Each is reached by the arrows, and shows when it is the one chosen.
	const names = await options.allTextContents();
	for (const name of [...names.slice(1), names[0]]) {
		await page.keyboard.press('ArrowDown');
		const chosen = menu.getByRole('option', { selected: true });
		await expect(chosen).toHaveText(name);
		await expect(chosen).toBeInViewport({ ratio: 1 });
	}
	await page.keyboard.press('Escape');
	await expect(menu).toBeHidden();
	await expect(box(page)).toBeVisible();
});

test("a comment's checklist boxes sit beside their text's first line", async ({ page }) => {
	await ownPage(page);
	await page.keyboard.type('Before the list');
	await page.keyboard.press('Enter');
	await page.keyboard.type('[ ] water the plants');
	await page.keyboard.press('Enter');
	await page.keyboard.type('weed');
	/** For each box: how far its middle is from its first line's, and that line's height. */
	const offsets = (root: string) =>
		page.evaluate((sel) => {
			const items = document.querySelectorAll(`${sel} ul[data-type="taskList"] > li`);
			return [...items].map((li) => {
				const input = li.querySelector('input')!.getBoundingClientRect();
				const words = document.createRange();
				words.selectNodeContents(li.querySelector(':scope > div')!);
				const line = words.getClientRects()[0];
				const p = li.querySelector('p')!;
				const lineHeight = parseFloat(getComputedStyle(p).lineHeight);
				// The line box, around the words' own box.
				const top = line.top + line.height / 2 - lineHeight / 2;
				return {
					off: Math.abs(input.top + input.height / 2 - (top + lineHeight / 2)),
					inLine:
						input.top + input.height / 2 > top && input.top + input.height / 2 < top + lineHeight,
					beside: input.right < line.left
				};
			});
		}, root);
	const check = async (root: string) => {
		const found = await offsets(root);
		expect(found).toHaveLength(2);
		for (const f of found) {
			expect(f.inLine).toBe(true);
			expect(f.off).toBeLessThan(2);
			expect(f.beside).toBe(true);
		}
	};
	await check('[aria-label="Your comment on the note"]');
	await send(page);
	await expect(comments(page).getByRole('checkbox', { name: 'weed' })).toBeVisible();
	await check('[aria-label="Comments on the note"]');
});
