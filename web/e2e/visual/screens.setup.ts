import { expect, test as setup, type Page } from '@playwright/test';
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
	await expect(page.getByRole('heading', { name: 'Notebook', exact: true })).toBeVisible();

	const { id: ws } = await api(page, 'POST', '/notebooks', { name: 'The Boathouse' });
	const make = async (entity: string, body: unknown) =>
		(await api(page, 'POST', `/notebooks/${ws}/${entity}`, body)).id as string;

	const series = await make('series', { name: 'The Tideland Books', sort_key: 'a0' });
	const subnotebook = await make('subnotebooks', {
		name: 'Low Water',
		type: 'novel',
		author_name: 'Sam Rivera',
		series_id: series,
		series_number: '1',
		color: 'blue',
		sort_key: 'a0'
	});
	for (const [i, [name, type, fields]] of (
		[
			['High Ground', 'novel', { series_id: series, series_number: '2', color: 'green' }],
			['Letters from the Ferry', 'collection', { color: 'amber', status: 'revising' }],
			['The Lamp Room', 'stage_play', { status: 'idea' }],
			['On Keeping Bees', 'essay', { status: 'finished' }]
		] as const
	).entries())
		await make('subnotebooks', { name, type, sort_key: `a${i + 1}`, ...fields });

	const section = (sort_key: string, fields: Record<string, unknown>) =>
		make('sections', { subnotebook_id: subnotebook, sort_key, ...fields });
	const part = await section('a0', { kind: 'part', title: 'Ebb' });
	let open = '';
	for (const [c, [chapter, scenes]] of (
		[
			['The harbor', ['Morning', 'The empty mooring', 'What the ferryman said']],
			['', ['The boat shed']],
			['The causeway', ['Halfway across', 'The lamp']]
		] as const
	).entries()) {
		const parent_id = await section(`a${c}`, { kind: 'chapter', title: chapter, parent_id: part });
		for (const [s, title] of scenes.entries()) {
			const id = await section(`a${s}`, {
				kind: 'scene',
				title,
				parent_id,
				synopsis: s ? '' : 'Nobody has seen the boat since Tuesday.',
				included: title !== 'What the ferryman said',
				body: [
					'The tide had gone out past the last post, and the boats lay over on their sides in the mud.',
					'"You could walk to the island," Ada said.',
					'"You could *start* to," said her uncle. He did not look up from the rope.'
				].join('\n\n')
			});
			open ||= id;
		}
	}

	// The series' bible, which the book uses.
	const space_id = await make('spaces', { kind: 'bible', series_id: series });
	const island = await make('notes', {
		space_id,
		title: 'The island',
		sort_key: 'a0',
		body: [
			'What the island is like, for the whole series.',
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
		space_id,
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
	writeFileSync(SEED, JSON.stringify({ ws, subnotebook, series, section: open, island }));
	await page.context().storageState({ path: STATE });
});
