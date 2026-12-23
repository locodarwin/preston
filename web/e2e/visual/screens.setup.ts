import { expect, test as setup, type Page } from '@playwright/test';
import { atHome } from '../helpers';
import { readFileSync, writeFileSync } from 'node:fs';
import { DATA, SEED, STATE } from './screens';

async function api(page: Page, method: string, path: string, body?: unknown) {
	const out = await page.evaluate(
		async ([method, path, body]) => {
			const res = await fetch('/api/v1' + path, {
				method,
				headers: { 'Content-Type': 'application/json' },
				body: body === undefined ? undefined : JSON.stringify(body)
			});
			const text = await res.text();
			return { status: res.status, body: text ? JSON.parse(text) : null };
		},
		[method, path, body] as const
	);
	expect(out.status, `${method} ${path}: ${JSON.stringify(out.body)}`).toBeLessThan(300);
	return out.body;
}

// One notebook for every main screen's screenshot. The app's clock is
// fixed at TODAY; what shows when something was changed is covered in the pictures.
setup('make the notebook the screens show', async ({ page }) => {
	let link = '';
	await expect
		.poll(() => {
			const log = readFileSync(`${DATA}/server.log`, 'utf8');
			link = log.match(/http:\/\/localhost:4276\/setup\?token=[\w-]+/)?.[0] ?? '';
			return link;
		})
		.not.toBe('');
	await page.goto(link);
	await page.getByLabel('Name').fill('Sam Rivera');
	await page.getByLabel('Email').fill('sam@example.com');
	await page.getByRole('button', { name: 'Create account' }).click();
	await page.getByRole('button', { name: 'Skip for now' }).click();
	await atHome(page);

	const { id: ws } = await api(page, 'POST', '/notebooks', { name: 'The Boathouse' });
	const make = async (entity: string, body: unknown) =>
		(await api(page, 'POST', `/notebooks/${ws}/${entity}`, body)).id as string;

	const subnotebook = await make('subnotebooks', {
		name: 'The island',
		description: 'What to know before the summer.',
		color: 'blue',
		sort_key: 'a0'
	});
	for (const [i, [name, fields]] of (
		[
			['Kitchen', { color: 'green' }],
			['Trips', { color: 'amber', description: 'Where to, and what to take.' }],
			['Bees', {}],
			['Workshop', { color: 'teal' }]
		] as const
	).entries())
		await make('subnotebooks', { name, sort_key: `a${i + 1}`, ...fields });
	for (const [i, title] of ['The mooring', 'The boat shed', 'Lamp room'].entries())
		await make('notes', { subnotebook_id: subnotebook, title, sort_key: `a${i + 1}` });
	await make('notes', { title: 'Rope: 20 m, the blue one', sort_key: 'a0' });

	const island = await make('notes', {
		subnotebook_id: subnotebook,
		title: 'Getting there',
		sort_key: 'a0',
		body: [
			'What the island is like, and how to reach it.',
			'',
			'## The causeway',
			'',
			'Dry for two hours either side of low water.',
			'',
			'### In winter',
			'',
			'Nobody crosses after four.',
			'',
			'## Boats',
			'',
			'| Boat | Whose | Where |',
			'| --- | --- | --- |',
			'| Marigold | Ada | The mooring |',
			'| Heron | The ferryman | The slip |',
			'',
			'## Still to settle',
			'',
			'- [x] The name of the island',
			'- [ ] Which way the lamp faces'
		].join('\n')
	});
	await make('notes', {
		subnotebook_id: subnotebook,
		parent_id: island,
		title: 'Tide tables',
		body: 'High water is an hour later each day.',
		sort_key: 'a0'
	});

	// The subnotebook's files: folders only, which show no dates that would change by the day.
	for (const name of ['Maps', 'Photos', 'Research'])
		await make('folders', { subnotebook_id: subnotebook, name });

	await page.goto(`/?ws=${ws}`);
	await expect(page.locator('.sync.synced').first()).toBeAttached();
	writeFileSync(SEED, JSON.stringify({ ws, subnotebook, island }));
	await page.context().storageState({ path: STATE });
});
