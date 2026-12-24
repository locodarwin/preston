import { expect, test } from './test';
import { axe } from './axe';
import { apiCall, newPerson, noteAt, noteText, OWNER, SIGNED_OUT } from './helpers';

test.use({ storageState: OWNER });
test.skip(({ isMobile }) => isMobile, 'the phone sees the same forms; phone.e2e.ts measures them');

test('a token is made, shown once, works as its owner, and is revoked', async ({
	browser,
	request
}, info) => {
	const { page: own, context } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Tess');
	const origin = info.project.use.baseURL!;
	await own.goto('/settings/tokens');
	await expect(own.getByRole('heading', { name: 'API tokens', exact: true })).toBeVisible();
	await expect(own.getByText('You have no API tokens.')).toBeVisible();
	await axe(own);

	await own.getByLabel('Name').fill('Backup script');
	await own.getByRole('radio', { name: 'All your notebooks, and any you join later' }).check();
	await own.getByRole('button', { name: 'Make a token' }).click();
	const secretField = own.getByRole('textbox', { name: 'Your new token, Backup script' });
	await expect(secretField).toBeFocused();
	const secret = await secretField.inputValue();
	expect(secret).toMatch(/^preston_/);
	await axe(own);

	// The list says what it is, and never the token.
	const list = own.getByRole('list', { name: 'API tokens' });
	await expect(list).toContainText('Backup script');
	await expect(list).toContainText('Read only');
	await expect(list).toContainText('not used yet');
	await expect(list).not.toContainText(secret);

	// It works, from outside the browser, within what it was made for.
	const headers = { Authorization: `Bearer ${secret}` };
	const me = await request.get(`${origin}/api/v1/me`, { headers });
	expect(me.status()).toBe(200);
	const ws = await apiCall(own, 'GET', '/notebooks');
	const subnotebooks = `${origin}/api/v1/notebooks/${ws.body[0].id}/subnotebooks`;
	expect((await request.get(subnotebooks, { headers })).status()).toBe(200);
	const refused = await request.post(subnotebooks, {
		headers,
		data: { name: 'No' }
	});
	expect(refused.status()).toBe(403);
	expect(await refused.text()).toContain('read only');
	expect((await request.get(`${origin}/api/v1/me/tokens`, { headers })).status()).toBe(403);

	await own.reload();
	await expect(own.getByRole('textbox', { name: 'Your new token, Backup script' })).toHaveCount(0);
	await expect(list).toContainText('last used');
	await expect(list).toContainText('All your notebooks');

	// Its reach changes and the token stays: one notebook now. The dialog
	// starts on the choice made, and Cancel and Save go back to Change.
	const changeButton = own.getByRole('button', { name: 'Change what Backup script reaches' });
	await changeButton.click();
	const change = own.getByRole('dialog', { name: 'Change what Backup script reaches' });
	await expect(change.getByRole('radio', { name: /^All your notebooks/ })).toBeFocused();
	await change.getByRole('button', { name: 'Cancel' }).click();
	await expect(change).toHaveCount(0);
	await expect(changeButton).toBeFocused();
	await changeButton.click();
	await change.getByRole('radio', { name: 'These places only' }).check();
	await change.getByRole('checkbox', { name: ws.body[0].name }).check();
	await axe(own);
	await change.getByRole('button', { name: 'Save' }).click();
	await expect(change).toHaveCount(0);
	await expect(changeButton).toBeFocused();
	// Again, it starts on These places only, the choice now.
	await changeButton.press('Enter');
	await expect(change.getByRole('radio', { name: 'These places only' })).toBeFocused();
	await own.keyboard.press('Escape');
	await expect(change).toHaveCount(0);
	await expect(changeButton).toBeFocused();
	await expect(list).toContainText(ws.body[0].name);
	expect((await request.get(subnotebooks, { headers })).status()).toBe(200);

	// In the security log.
	await own.goto('/settings/security');
	await expect(own.getByText('Made the API token Backup script')).toBeVisible();

	await own.goto('/settings/tokens');
	await own.getByRole('button', { name: 'Revoke Backup script' }).click();
	await own.getByRole('button', { name: 'Confirm revoke Backup script' }).click();
	await expect(own.getByText('You have no API tokens.')).toBeVisible();
	expect((await request.get(`${origin}/api/v1/me`, { headers })).status()).toBe(401);
	await context.close();
});

test('a token that writes changes the notebook as its owner', async ({
	browser,
	request
}, info) => {
	const {
		page: own,
		context,
		notebook
	} = await newPerson(() => browser.newContext(SIGNED_OUT), 'Vic');
	const origin = info.project.use.baseURL!;
	await own.goto('/settings/tokens');
	await own.getByLabel('Name').fill('Backup script');
	await own.getByRole('radio', { name: 'All your notebooks, and any you join later' }).check();
	await own.getByRole('radio', { name: 'Read and write' }).check();
	await own.getByRole('button', { name: 'Make a token' }).click();
	const secret = await own
		.getByRole('textbox', { name: 'Your new token, Backup script' })
		.inputValue();
	const made = await request.post(`${origin}/api/v1/notebooks/${notebook.id}/subnotebooks`, {
		headers: { Authorization: `Bearer ${secret}` },
		data: { name: 'From a script' }
	});
	expect(made.status()).toBe(201);
	await own.goto(`/?ws=${notebook.id}`);
	await expect(own.locator('#main').getByRole('link', { name: /From a script/ })).toBeVisible();
	await context.close();
});

test('an agent with a token for one place works there with the tools, and nowhere else', async ({
	browser,
	request
}) => {
	const {
		page: own,
		context,
		notebook
	} = await newPerson(() => browser.newContext(SIGNED_OUT), 'Wren');
	const at = `/notebooks/${notebook.id}`;
	const make = async (collection: string, body: object) =>
		(await apiCall(own, 'POST', `${at}/${collection}`, body)).body as { id: string };
	const kitchen = await make('subnotebooks', { name: 'Kitchen' });
	const attic = await make('subnotebooks', { name: 'Attic' });
	const soup = await make('notes', { title: 'Soup', body: 'Leeks', subnotebook_id: kitchen.id });
	await make('notes', { title: 'Boxes', subnotebook_id: attic.id });

	await own.goto('/settings/tokens');
	await own.getByLabel('Name').fill('Helper');
	await own.getByRole('radio', { name: 'Read and write' }).check();
	await own.getByRole('radio', { name: 'These places only' }).check();
	await own.getByRole('checkbox', { name: notebook.name }).uncheck();
	const places = own.getByRole('group', { name: `Places in ${notebook.name}` });
	if (!(await places.isVisible()))
		await own.getByRole('button', { name: `Places in ${notebook.name}` }).click();
	await places.getByRole('checkbox', { name: 'Kitchen' }).check();
	await axe(own);
	await own.getByRole('button', { name: 'Make a token' }).click();
	const secret = await own.getByRole('textbox', { name: 'Your new token, Helper' }).inputValue();
	await expect(own.getByRole('list', { name: 'API tokens' })).toContainText('1 place in');
	const address = await own.getByLabel('MCP server', { exact: true }).inputValue();

	const tool = async (name: string, args: object) => {
		const answer = await request.post(address, {
			headers: {
				Authorization: `Bearer ${secret}`,
				Accept: 'application/json, text/event-stream'
			},
			data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }
		});
		expect(answer.status()).toBe(200);
		return JSON.stringify((await answer.json()).result);
	};
	const found = await tool('find_notes', {});
	expect(found).toContain('Soup');
	expect(found).not.toContain('Boxes');

	// Someone types in the note while the agent adds to it: both are there.
	await own.goto(noteAt(notebook.id, soup.id));
	const text = noteText(own);
	await expect(text).toContainText('Leeks');
	await text.click();
	await own.keyboard.press('Control+End');
	await own.keyboard.type(' and some salt', { delay: 20 });
	await tool('add_to_note', { note: soup.id, text: 'From the helper.' });
	await expect(text).toContainText('From the helper.');
	await expect(text).toContainText('Leeks and some salt');
	await context.close();
});

test('a bot works where it may, under its name, and what it did is undone', async ({
	browser,
	request
}, info) => {
	const {
		page: own,
		context,
		notebook
	} = await newPerson(() => browser.newContext(SIGNED_OUT), 'Yara');
	const at = `/notebooks/${notebook.id}`;
	const make = async (collection: string, body: object) =>
		(await apiCall(own, 'POST', `${at}/${collection}`, body)).body as { id: string };
	const kitchen = await make('subnotebooks', { name: 'Kitchen' });
	const soup = await make('notes', { title: 'Soup', body: 'Leeks', subnotebook_id: kitchen.id });

	await own.goto('/settings/bots');
	await own.getByLabel('Name of a new bot').fill('Robin');
	await own.getByRole('button', { name: 'Make a bot' }).click();
	const robin = own.getByRole('group', { name: 'Settings of Robin' });
	for (const box of await robin.getByRole('checkbox').all()) await expect(box).not.toBeChecked();
	const places = robin.getByRole('group', { name: `Places in ${notebook.name}` });
	await robin.getByRole('button', { name: `Places in ${notebook.name}` }).click();
	await places.getByRole('checkbox', { name: 'Kitchen' }).check();
	await robin.getByRole('button', { name: 'Save places' }).click();
	const list = own.getByRole('list', { name: 'Bots' });
	await expect(list).toContainText('1 place in');
	await robin.getByLabel('Name of the token').fill('Laptop');
	await robin.getByRole('button', { name: 'Make a token' }).click();
	const secret = await robin.getByRole('textbox', { name: 'The new token, Laptop' }).inputValue();
	await axe(own);

	const origin = info.project.use.baseURL!;
	const headers = { Authorization: `Bearer ${secret}` };
	const text = `${origin}/api/v1${at}/notes/${soup.id}/text`;
	expect((await request.post(text, { headers, data: { append: 'Salt' } })).status()).toBe(200);
	const later = { ...headers, 'Preston-Run': 'Later' };
	const again = await request.post(text, { headers: later, data: { append: 'Pepper' } });
	expect(again.status()).toBe(200);
	const thread = await make('note-threads', { note_id: soup.id, quote: 'Leeks' });
	const comment = await request.post(`${origin}/api/v1${at}/note-comments`, {
		headers,
		data: { note_id: soup.id, thread_id: thread.id, body: 'More salt?' }
	});
	expect(comment.status()).toBe(201);

	// Its name, in a notebook that is only Yara's.
	await own.goto(noteAt(notebook.id, soup.id));
	await expect(noteText(own)).toContainText('Salt');
	await own.getByRole('button', { name: /^Comments on this note/ }).click();
	await expect(own.getByRole('article', { name: 'Comments on: Leeks' })).toContainText('Robin');

	await own.goto('/settings/bots');
	await own.getByRole('button', { name: 'Set up Robin' }).click();
	const done = robin.getByRole('list', { name: 'What was done' });
	await expect(done.getByRole('link', { name: 'Soup' })).toHaveCount(2);
	await axe(own);
	await done.getByRole('button', { name: /^Undo everything since/ }).click();
	await done.getByRole('button', { name: /^Confirm undo of everything since/ }).click();
	await expect(done.getByText('Undone')).toHaveCount(2);
	expect((await apiCall(own, 'GET', `${at}/notes/${soup.id}`)).body).toMatchObject({
		body: 'Leeks'
	});

	await own.getByRole('button', { name: 'Switch off Robin' }).click();
	await expect(own.getByRole('button', { name: 'Switch on Robin' })).toBeVisible();
	expect((await request.get(`${origin}/api/v1/me`, { headers })).status()).toBe(401);
	await context.close();
});
