// A Preston book file from one person's library to another's, on a real server:
// the text, pictures and files all arrive. The dialogs by themselves are tested
// in src/lib/components/exchange/harness, and the format in src/lib/bookfile.
import { readFileSync } from 'node:fs';
import JSZip from 'jszip';
import { expect, test, type Page } from '@playwright/test';
import {
	apiCall,
	make,
	makePage,
	makeProject,
	newPerson,
	pngBuffer,
	SIGNED_OUT,
	synced
} from './helpers';

test.skip(({ isMobile }) => isMobile, 'the same workers on every screen');

/** What is in a project's text, and each file in it with its folder and bytes. */
async function contents(page: Page, ws: string, project: string) {
	const get = async (path: string) => (await apiCall(page, 'GET', `/libraries/${ws}/${path}`)).body;
	const sections = (await get(`sections?project_id=${project}`)).items as {
		title: string;
		body?: string;
		synopsis?: string;
	}[];
	const src = /\/api\/v1\/libraries\/[^)\s]+\/file/g;
	const bodies = sections.map((s) => s.body ?? '').join('\n');
	const pictures = await Promise.all(
		[...bodies.matchAll(src)].map(async ([at]) => {
			const answer = await page.request.get(at);
			return `${answer.status()} ${(await answer.body()).toString('base64')}`;
		})
	);
	return {
		sections: sections
			.map((s) => `${s.title} | ${s.synopsis} | ${(s.body ?? '').replace(src, 'a picture')}`)
			.sort(),
		pictures
	};
}

test('a book goes to another library in one file, with its pictures and files', async ({
	browser
}) => {
	const from = await newPerson(() => browser.newContext(SIGNED_OUT), 'Pia');
	const { page } = from;
	const ws = from.library.id as string;
	const { id } = await makeProject(page, ws, { name: 'Low Water' }, [
		{ title: 'The harbor', body: 'The tide was **out**.' }
	]);
	const upload = async (path: string, mimeType: string, buffer: Buffer) => {
		const answer = await page.request.post(`/api/v1/libraries/${ws}/file-uploads`, {
			headers: { Origin: new URL(page.url()).origin },
			multipart: { project_id: id, path, file: { name: path.split('/').pop()!, mimeType, buffer } }
		});
		expect(answer.status()).toBe(201);
		return (await answer.json()) as { version: { id: string } };
	};
	const map = await upload('map.png', 'image/png', pngBuffer(61, 40));
	const notes = Buffer.from('%PDF-1.4 the tide tables');
	await upload('Research/tides.pdf', 'application/pdf', notes);
	const src = `/api/v1/libraries/${ws}/file-versions/${map.version.id}/file`;
	const made = await apiCall(page, 'POST', `/libraries/${ws}/sections`, {
		project_id: id,
		kind: 'scene',
		title: 'A map',
		synopsis: 'Where it is.',
		body: `![The map](${src})`
	});
	expect(made.status).toBeLessThan(300);

	await page.goto(`/projects/${id}?ws=${ws}`);
	await synced(page);
	await page.getByRole('button', { name: 'More for this project' }).click();
	await page.getByRole('menuitem', { name: 'Export…' }).click();
	const dialog = page.getByRole('dialog', { name: 'Export Low Water' });
	await dialog.getByRole('radio', { name: /^Preston book file/ }).check();
	const saving = page.waitForEvent('download');
	await dialog.getByRole('button', { name: 'Export Preston book file' }).click();
	const file = await saving;
	// WebKit writes the space as an underscore.
	expect(file.suggestedFilename()).toMatch(/^Low[ _]Water\.preston\.zip$/);
	const bytes = readFileSync(await file.path());
	const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
	expect(await zip.file('Low Water/Files/Research/tides.pdf')!.async('nodebuffer')).toEqual(notes);
	expect(await zip.file('Low Water/Manuscript/02 A map.md')!.async('string')).toContain(
		'![The map](../Files/map.png)'
	);

	const to = await newPerson(() => browser.newContext(SIGNED_OUT), 'Rolf');
	const there = to.library.id as string;
	await to.page.goto(`/?ws=${there}`);
	await to.page.getByRole('button', { name: 'Import…' }).click();
	await to.page
		.getByRole('dialog', { name: 'Import a book' })
		.locator('input[type="file"]')
		.first()
		.setInputFiles({ name: 'Low Water.preston.zip', mimeType: 'application/zip', buffer: bytes });
	const restoring = to.page.getByRole('dialog', { name: 'Restore from Low Water' });
	await restoring.getByRole('button', { name: 'Restore' }).click();
	await expect(to.page).toHaveURL(/\/projects\/[0-9a-f-]{36}/);
	const copy = /projects\/([0-9a-f-]{36})/.exec(to.page.url())![1];
	await expect
		.poll(() =>
			to.page
				.locator('img[alt="The map"]')
				.evaluateAll((all) => (all as HTMLImageElement[]).map((i) => i.naturalWidth))
		)
		.toEqual([61]);
	const before = await contents(page, ws, id);
	expect(before.pictures).toHaveLength(1);
	await expect.poll(() => contents(to.page, there, copy), { timeout: 20_000 }).toEqual(before);
	await to.page.goto(`/projects/${copy}?tab=files&ws=${there}`);
	await to.page.getByText('Research', { exact: true }).first().dblclick();
	await expect(to.page.getByText('tides.pdf').first()).toBeVisible();

	await to.context.close();
	await from.context.close();
});

test('a whole library goes to another in one file, and says that bibles and notes do not', async ({
	browser
}) => {
	const from = await newPerson(() => browser.newContext(SIGNED_OUT), 'Pia');
	const { page } = from;
	const ws = from.library.id as string;
	const series = await make(page, ws, 'series', { name: 'Tideland', sort_key: 'a0' });
	const books: string[] = [];
	for (const [i, [name, more]] of (
		[
			['Low Water', { series_id: series, series_number: '1' }],
			['High Ground', { series_id: series, series_number: '2' }],
			['The Lamp Room', {}]
		] as const
	).entries())
		books.push(
			(
				await makeProject(page, ws, { name, sort_key: `a${i}`, ...more }, [
					{ title: 'First', body: `The *first* words of ${name}.` },
					{ title: 'Second', body: `The second words of ${name}.\n\nAnd its last.` }
				])
			).id
		);
	const [low, , lamp] = books;
	const away = await apiCall(page, 'PATCH', `/libraries/${ws}/projects/${lamp}`, {
		archived_at: new Date().toISOString()
	});
	expect(away.status, JSON.stringify(away.body)).toBeLessThan(300);
	await makePage(page, ws, { title: 'Ada', body: 'She keeps the lamp.', project_id: low });
	const shared = await make(page, ws, 'spaces', { kind: 'notes', series_id: series });
	await make(page, ws, 'pages', { space_id: shared, title: 'Plans', body: 'x', sort_key: 'a0' });

	await page.goto(`/?ws=${ws}`);
	await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible();
	await synced(page);
	await page.keyboard.press('Control+k');
	await page.getByLabel('Search for a project, section or command').fill('export');
	await page.getByRole('option', { name: /^Export the library/ }).click();
	const exporting = page.getByRole('dialog', { name: /^Export / });
	await expect(exporting).toContainText('3 writing projects');
	await exporting.getByRole('button', { name: 'Export library' }).click();
	const left = exporting.getByRole('region', { name: 'Left out' }).getByRole('listitem');
	const LEFT = [
		'Low Water: Its project compendium and notes are not in the file.',
		'High Ground: Its project compendium and notes are not in the file.',
		'Tideland: Its series compendium and notes are not in the file.'
	];
	await expect(left).toHaveText(LEFT);
	const saving = page.waitForEvent('download');
	await exporting.getByRole('button', { name: 'Download' }).click();
	const bytes = readFileSync(await (await saving).path());

	const to = await newPerson(() => browser.newContext(SIGNED_OUT), 'Rolf');
	const there = to.library.id as string;
	await to.page.goto(`/?ws=${there}`);
	await to.page.getByRole('button', { name: 'Import…' }).click();
	await to.page
		.getByRole('dialog', { name: 'Import a book' })
		.locator('input[type="file"]')
		.first()
		.setInputFiles({ name: 'all.preston.zip', mimeType: 'application/zip', buffer: bytes });
	const restoring = to.page.getByRole('dialog', { name: /^Restore from / });
	await expect(
		restoring.getByRole('region', { name: 'Not in the file' }).getByRole('listitem')
	).toHaveText(LEFT);
	await restoring.getByRole('button', { name: 'Restore' }).click();
	await expect(to.page).toHaveURL(/\/projects\/[0-9a-f-]{36}/);
	await synced(to.page);

	/** Every project as a library has it, its text in order. */
	const all = async (p: Page, library: string) => {
		const get = async (path: string) =>
			(await apiCall(p, 'GET', `/libraries/${library}/${path}`)).body.items;
		const names = new Map(
			((await get('series')) as { id: string; name: string }[]).map((s) => [s.id, s.name])
		);
		const projects = (await get('projects')) as Record<string, string | null>[];
		const by = (a: Record<string, string | null>, b: Record<string, string | null>) =>
			a.sort_key! < b.sort_key! ? -1 : 1;
		return Promise.all(
			projects
				.sort(by)
				.map(async (x) => [
					x.name,
					names.get(x.series_id ?? ''),
					x.series_number,
					x.archived_at !== null,
					((await get(`sections?project_id=${x.id}`)) as Record<string, string | null>[])
						.sort(by)
						.map((s) => [s.title, s.body])
				])
		);
	};
	const was = await all(page, ws);
	expect(was.map((x) => x.slice(0, 4))).toEqual([
		['Low Water', 'Tideland', '1', false],
		['High Ground', 'Tideland', '2', false],
		['The Lamp Room', undefined, '', true]
	]);
	await expect.poll(() => all(to.page, there), { timeout: 20_000 }).toEqual(was);

	await to.context.close();
	await from.context.close();
});
