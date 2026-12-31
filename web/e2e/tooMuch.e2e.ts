// Text and files that ask for more than a browser can draw, written by someone else, and what
// a diagram links to. The page stays up, and says or shows what it can't draw.
import { expect, test, type Page } from './test';
import { makeSubnotebook, newPerson, noteAt, noteText, SIGNED_OUT } from './helpers';

const nested = (n: number) => '$`' + '\\sqrt{'.repeat(n) + 'x' + '}'.repeat(n) + '`$';
const diagram = (source: string) => '```mermaid\n' + source + '\n```';

async function notesOf(newContext: Parameters<typeof newPerson>[0], bodies: string[]) {
	const { page, notebook } = await newPerson(newContext, 'Tove');
	const ws = notebook.id;
	const { notes } = await makeSubnotebook(
		page,
		ws,
		{ name: 'Harbor' },
		bodies.map((body, i) => ({ title: `Note ${i}`, body: `${body}\n\nThe end of it.` }))
	);
	return { page, ws, notes };
}
const opens = async (page: Page, ws: string, id: string) => {
	await page.goto(noteAt(ws, id));
	await expect(noteText(page)).toContainText('The end of it.');
};

test('a formula within itself hundreds of times stays as it is written', async ({ browser }) => {
	const { page, ws, notes } = await notesOf(
		() => browser.newContext(SIGNED_OUT),
		[nested(400), nested(6)]
	);
	await opens(page, ws, notes[0]!);
	await expect(noteText(page)).toContainText('\\sqrt{\\sqrt{');
	await expect(noteText(page).locator('.katex')).toHaveCount(0);
	await opens(page, ws, notes[1]!);
	await expect(noteText(page).locator('.katex')).toHaveCount(1);
	await page.close();
});

test('a diagram that would take minutes shows as its source', async ({ browser }) => {
	const { page, ws, notes } = await notesOf(
		() => browser.newContext(SIGNED_OUT),
		[diagram('block-beta\n columns 1\n space:1000000\n a')]
	);
	await opens(page, ws, notes[0]!);
	// Its source, or on a wide note the block as it is written.
	await expect(noteText(page)).toContainText('space:1000000');
	await expect(noteText(page).locator('.drawing svg')).toHaveCount(0);
	await page.close();
});

test('long words in a code block, in no language, hold nothing up', async ({ browser }) => {
	const words = 'the tide comes in over the flat sand\n'.repeat(1500);
	const { page, ws, notes } = await notesOf(
		() => browser.newContext(SIGNED_OUT),
		['```\n' + words + '```']
	);
	await opens(page, ws, notes[0]!);
	await expect(noteText(page).locator('pre')).toContainText('the tide comes in');
	await page.close();
});

test("a diagram's link to another site opens a tab of its own", async ({ browser }) => {
	const { page, ws, notes } = await notesOf(
		() => browser.newContext(SIGNED_OUT),
		[diagram('flowchart LR\n A[Here] --> B[There]\n click B "https://charts.example/x"')]
	);
	await page.addInitScript(() => {
		window.open = (...asked) => {
			document.documentElement.dataset.asked = asked.join(' ');
			return null;
		};
	});
	await opens(page, ws, notes[0]!);
	const at = page.url();
	await noteText(page).locator('.diagram-block a').click();
	await expect(page.locator('html')).toHaveAttribute(
		'data-asked',
		'https://charts.example/x _blank noopener,noreferrer'
	);
	expect(page.url()).toBe(at);
	await page.close();
});

test('a pasted cell across a million columns makes no million cells', async ({
	browser,
	isMobile
}) => {
	test.skip(isMobile, 'pasting is the same on a phone');
	const { page, ws, notes } = await notesOf(() => browser.newContext(SIGNED_OUT), ['Tides.']);
	await opens(page, ws, notes[0]!);
	await noteText(page).click();
	await noteText(page).evaluate((el) => {
		const clipboardData = new DataTransfer();
		clipboardData.setData(
			'text/html',
			'<table><tr><td colspan="1000000">High</td></tr><tr><td>Low</td></tr></table>'
		);
		el.dispatchEvent(
			new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })
		);
	});
	await expect(noteText(page).locator('td', { hasText: 'High' })).toBeVisible();
	expect(await noteText(page).locator('td').count()).toBeLessThanOrEqual(1001);
	await page.close();
});

test('a PDF that says it has millions of pages is offered as a download', async ({
	browser,
	isMobile
}) => {
	test.skip(isMobile, 'the viewers are the same on a phone');
	const { page, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Tove');
	const ws = notebook.id;
	await page.goto(`/files?ws=${ws}`);
	// The tree of pages names its last page after a branch that says it has the others.
	const objects = [
		'<</Type/Catalog/Pages 2 0 R>>',
		'<</Type/Pages/Count 5000000/Kids[4 0 R 3 0 R]>>',
		'<</Type/Page/MediaBox[0 0 200 200]>>',
		'<</Type/Pages/Count 4999999/Kids[3 0 R]>>'
	];
	let made = '%PDF-1.4\n';
	const starts = objects.map((o, i) => {
		const at = made.length;
		made += `${i + 1} 0 obj\n${o}\nendobj\n`;
		return `${String(at).padStart(10, '0')} 00000 n \n`;
	});
	const table = made.length;
	made += `xref\n0 5\n0000000000 65535 f \n${starts.join('')}trailer\n<</Size 5/Root 1 0 R>>\nstartxref\n${table}\n%%EOF`;
	await page.evaluate(
		async ({ ws, made }) => {
			const form = new FormData();
			form.append('file', new Blob([made]), 'Plan.pdf');
			await fetch(`/api/v1/notebooks/${ws}/file-uploads`, { method: 'POST', body: form });
		},
		{ ws, made }
	);
	await page.reload();
	await page.getByRole('button', { name: 'Plan.pdf' }).first().click();
	await expect(page.getByText('This file is too large to show here')).toBeVisible();
	await page.close();
});
