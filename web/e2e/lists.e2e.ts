// A note's other names and a template's fields are lists: two people who each change one
// while apart both keep what they did.
import { expect, test } from './test';
import {
	apiCall,
	make,
	makeNote,
	makeSubnotebook,
	newMember,
	newOwner,
	noteAt,
	serverNote,
	SIGNED_OUT,
	synced
} from './helpers';

test('names that two people add to a note while apart are all there, and one taken out is not', async ({
	browser
}) => {
	const { page: ada } = await newOwner(browser, 'Ada');
	const {
		page: ben,
		context,
		notebook
	} = await newMember(ada, () => browser.newContext(SIGNED_OUT), 'Ben');
	const ws = notebook.id;
	const shed = (await makeSubnotebook(ada, ws, { name: 'Shed' })).id;
	const id = await makeNote(ada, ws, { title: 'Harbor', subnotebook_id: shed });
	await apiCall(ada, 'PATCH', `/notebooks/${ws}/notes/${id}`, { aliases: ['Quay', 'Port'] });
	const names = async () => (await serverNote(ada, ws, id)).aliases;
	for (const page of [ada, ben]) {
		await page.goto(noteAt(ws, id));
		await expect(page.getByLabel('Another name')).toBeVisible();
		await synced(page);
	}
	await context.setOffline(true);
	await ben.getByLabel('Another name').fill('Haven');
	await ben.keyboard.press('Enter');
	await ada.getByLabel('Another name').fill('Dock');
	await ada.keyboard.press('Enter');
	await ada.getByLabel('Remove the name Port').click();
	await expect.poll(names).toEqual(['Quay', 'Dock']);
	await context.setOffline(false);
	await expect.poll(names).toEqual(['Quay', 'Dock', 'Haven']);
	for (const page of [ada, ben]) {
		for (const name of ['Quay', 'Dock', 'Haven'])
			await expect(page.getByLabel(`Remove the name ${name}`)).toBeVisible();
		await expect(page.getByLabel('Remove the name Port')).toHaveCount(0);
	}
});

test('another name is saved while it is typed', async ({ browser }) => {
	const { page, notebook } = await newOwner(browser, 'Ada');
	const ws = notebook.id;
	const id = await makeNote(page, ws, { title: 'Harbor' });
	await apiCall(page, 'PATCH', `/notebooks/${ws}/notes/${id}`, { aliases: ['Quay'] });
	await page.goto(noteAt(ws, id));
	await page.getByLabel('Another name').click();
	const typing = page.keyboard.type('The old harbor of the town', { delay: 80 });
	await expect
		.poll(async () => (await serverNote(page, ws, id)).aliases.length, { intervals: [50] })
		.toBe(2);
	expect(await page.getByLabel('Another name').inputValue()).not.toMatch(/town$/);
	await typing;
	await page.keyboard.press('Enter');
	await expect
		.poll(async () => (await serverNote(page, ws, id)).aliases)
		.toEqual(['Quay', 'The old harbor of the town']);
});

test('a name that the note has already is not saved again, however long it is typed', async ({
	browser
}) => {
	const { page, notebook } = await newOwner(browser, 'Ada');
	const ws = notebook.id;
	const id = await makeNote(page, ws, { title: 'Harbor' });
	await apiCall(page, 'PATCH', `/notebooks/${ws}/notes/${id}`, { aliases: ['Quay'] });
	await page.goto(noteAt(ws, id));
	await expect(page.getByLabel('Remove the name Quay')).toBeVisible();
	let saved = 0;
	page.on('request', (r) => {
		if (r.url().endsWith('/sync/push') && r.postData()?.includes('aliases')) saved++;
	});
	const field = page.getByLabel('Another name');
	await field.fill('Quay');
	// Two goes at saving it, half a second apart.
	await page.waitForTimeout(700);
	await page.keyboard.type(' ');
	await page.waitForTimeout(700);
	await page.keyboard.press('Enter');
	await expect(field).toHaveValue('');
	await synced(page);
	expect(saved).toBe(0);
	// Gone on from, it is a name of its own, and the other stays.
	await field.fill('Quay');
	await page.waitForTimeout(700);
	await page.keyboard.type('side');
	await page.keyboard.press('Enter');
	await expect
		.poll(async () => (await serverNote(page, ws, id)).aliases)
		.toEqual(['Quay', 'Quayside']);
});

test("two people's changes to the fields of a template are both kept, as they are typed", async ({
	browser
}) => {
	const { page: ada } = await newOwner(browser, 'Ada');
	const {
		page: ben,
		context,
		notebook
	} = await newMember(ada, () => browser.newContext(SIGNED_OUT), 'Ben');
	const ws = notebook.id;
	const id = await make(ada, ws, 'note-templates', {
		name: 'Boat',
		color: 'teal',
		fields: [
			{ id: 'mast', name: 'Mast', kind: 'short_text' },
			{ id: 'sail', name: 'Sail', kind: 'choice', choices: ['red'] }
		]
	});
	const fields = async () =>
		(await apiCall(ada, 'GET', `/notebooks/${ws}/note-templates/${id}`)).body.fields.map(
			(f: { name: string; choices?: string[] }) => [f.name, ...(f.choices ?? [])].join(':')
		);
	for (const page of [ada, ben]) {
		await page.goto(`/unfiled?ws=${ws}&template=${id}`);
		await expect(page.getByLabel('Name of field 2')).toHaveValue('Sail');
		await synced(page);
	}
	await context.setOffline(true);
	await ben.getByLabel('Name of field 1').click();
	await ben.keyboard.press('End');
	await ben.keyboard.type(' of the ship, tall', { delay: 60 });
	// Commas and spaces stay as they are typed, though what is saved has none of the last.
	const choices = ada.getByLabel('Choices, with commas between');
	await choices.click();
	await ada.keyboard.press('End');
	await ada.keyboard.type(', blue, ', { delay: 60 });
	await expect.poll(fields).toEqual(['Mast', 'Sail:red:blue']);
	await expect(choices).toHaveValue('red, blue, ');
	await ada.keyboard.type('sea green', { delay: 60 });
	await expect.poll(fields).toEqual(['Mast', 'Sail:red:blue:sea green']);
	await context.setOffline(false);
	const both = ['Mast of the ship, tall', 'Sail:red:blue:sea green'];
	await expect.poll(fields).toEqual(both);
	await expect(ada.getByLabel('Name of field 1')).toHaveValue(both[0]);
	await expect(ben.getByLabel('Choices, with commas between')).toHaveValue('red, blue, sea green');
	// Going at once takes along what was typed last.
	await ben.keyboard.type('!');
	await ben.getByRole('button', { name: 'All templates' }).click();
	await expect.poll(fields).toEqual([`${both[0]}!`, both[1]]);
});
