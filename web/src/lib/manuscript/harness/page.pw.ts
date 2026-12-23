// How the page looks and moves: appearance, focus, typewriter, headings, a
// phone, and what is pasted into it.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { agree, cursor, ids, open, SCENE, text } from './helpers';

test('headings, numbers and what is left out', async ({ page }) => {
	await open(page, 'words=20000');
	const heads = page.locator('.ms-heading');
	await expect(heads.nth(0)).toHaveText('Dedication');
	await expect(heads.nth(1)).toHaveText(/^Prologue/);
	await expect(heads.nth(2)).toHaveText('Part One The Harbor');
	await expect(heads.nth(3)).toHaveText(/^Chapter One/);
	await expect(page.locator('.ms-excluded')).toHaveText('Not in the book');
	const labels = await page.locator('.ms-chapter .ms-label').allTextContents();
	expect(labels.slice(0, 4)).toEqual(['Prologue', 'Chapter One', 'Chapter Two', 'Chapter Three']);
	expect(labels.at(-1)).toBe('Epilogue');
	await page.getByLabel('Numbers').selectOption('roman');
	await expect(heads.nth(3)).toHaveText(/^Chapter I [A-Z]/);
});

test('going to a chapter far down lands on its heading', async ({ page }) => {
	await open(page, 'words=60000');
	const all = await ids(page);
	for (const i of [all.length - 6, 3, Math.floor(all.length / 2)]) {
		await page.evaluate((id) => window.bench.a.goTo(id), all[i]);
		await page.waitForTimeout(500);
		const off = await page.evaluate((id) => {
			const el = document.querySelector(`[data-id="${id}"]`)!;
			const box = document.querySelector('.ms-scroller')!.getBoundingClientRect();
			return el.getBoundingClientRect().top - box.top;
		}, all[i]);
		expect(Math.abs(off - 24)).toBeLessThanOrEqual(3);
	}
});

test('the settings change the text and not the cursor', async ({ page }) => {
	await open(page);
	await cursor(page, SCENE, 15);
	const line = page.locator('.ms-text > p').nth(4);
	const css = (name: string) =>
		line.evaluate((el, n) => getComputedStyle(el).getPropertyValue(n), name);
	expect(await css('font-size')).toBe('19px');
	await page.getByLabel('Size').fill('24');
	expect(await css('font-size')).toBe('24px');
	expect(parseFloat(await css('text-indent'))).toBeGreaterThan(20);
	await page.getByLabel(/^\s*Paragraphs/).selectOption('space');
	expect(await css('text-indent')).toBe('0px');
	expect(parseFloat(await css('margin-top'))).toBeGreaterThan(10);
	expect(await page.evaluate(() => window.bench.a.place()!.offset)).toBe(16);
});

test('focus mode dims all but the paragraph, and Escape leaves it', async ({ page }) => {
	await open(page);
	await cursor(page, SCENE, 5);
	await page.getByRole('button', { name: 'Focus mode' }).click();
	await cursor(page, SCENE, 5);
	const bright = page.locator('.ms-bright');
	await expect(bright).toHaveCount(1);
	const [on, off] = await page.evaluate(() => {
		const b = document.querySelector('.ms-bright')!;
		return [getComputedStyle(b).color, getComputedStyle(b.nextElementSibling!).color];
	});
	expect(on).not.toBe(off);
	await page.keyboard.press('Escape');
	await expect(bright).toHaveCount(0);
	await page.getByLabel('Dim').selectOption('sentence');
	await cursor(page, SCENE, 5);
	const sentence = (await bright.allTextContents()).join('');
	expect((await text(page, SCENE))!.startsWith(sentence)).toBe(true);
	expect(sentence).toMatch(/[.?]”? ?$/);
	await page.keyboard.type('new ');
	await agree(page);
});

test('typewriter keeps the line at one height', async ({ page }) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await open(page);
	await page.getByLabel('Typewriter').check();
	await cursor(page, SCENE, -1);
	await page.keyboard.type('Go. ');
	const middle = () =>
		page.evaluate(async () => {
			await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
			const { a } = window.bench;
			const c = a.view.coordsAtPos(a.state.selection.head);
			return (c.top + c.bottom) / 2;
		});
	const was = await middle();
	for (let i = 0; i < 6; i++) {
		await page.keyboard.press('Enter');
		await page.keyboard.type('Another line that is a little longer than the others are.');
		expect(Math.abs((await middle()) - was)).toBeLessThanOrEqual(2);
	}
});

test('typing at the bottom of the window keeps the cursor in it', async ({ page }) => {
	await open(page);
	await cursor(page, SCENE, -1);
	for (let i = 0; i < 25; i++) await page.keyboard.press('Enter');
	await page.keyboard.type('Down here');
	const seen = await page.evaluate(() => {
		const { a } = window.bench;
		const c = a.view.coordsAtPos(a.state.selection.head);
		const box = document.querySelector('.ms-scroller')!.getBoundingClientRect();
		return c.top >= box.top && c.bottom <= box.bottom;
	});
	expect(seen).toBe(true);
});

test.describe('on a phone', () => {
	test.use({ viewport: { width: 390, height: 760 } });
	test('the buttons are along the bottom and the text fits', async ({ page }) => {
		await open(page, 'words=6000&phone');
		await cursor(page, SCENE, 5);
		const bar = page.getByRole('toolbar', { name: 'Formatting' });
		await expect(bar).toBeVisible();
		await bar.getByRole('button', { name: 'Undo' }).isDisabled();
		await page.keyboard.type('hello');
		await bar.getByRole('button', { name: 'Undo' }).click();
		expect(await text(page, SCENE)).not.toContain('hello');
		const wide = await page.evaluate(() => {
			const s = document.querySelector('.ms-scroller')!;
			return s.scrollWidth - s.clientWidth;
		});
		expect(wide).toBeLessThanOrEqual(0);
	});
});

test('nothing for an accessibility checker to find', async ({ page }) => {
	await open(page);
	await cursor(page, SCENE, 0, [SCENE, 9]);
	await page.getByRole('button', { name: 'Find' }).first().click();
	await expect(page.locator('.find')).toBeVisible();
	const { violations } = await new AxeBuilder({ page }).include('.manuscript').analyze();
	expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
});

const paste = (page: Page, html: string, plain = '') =>
	page.evaluate(
		([h, t]) => {
			const data = new DataTransfer();
			if (h) data.setData('text/html', h);
			data.setData('text/plain', t);
			const e = new ClipboardEvent('paste', {
				bubbles: true,
				cancelable: true,
				clipboardData: data
			});
			// Firefox leaves out what a page puts in an event of its own making.
			if (!e.clipboardData?.types.length)
				Object.defineProperty(e, 'clipboardData', { value: data });
			window.bench.a.view.dom.dispatchEvent(e);
		},
		[html, plain]
	);
/** An empty scene to paste into, and what it holds after. */
async function empty(page: Page) {
	await open(page);
	await page.evaluate((i) => {
		const { a, ids } = window.bench;
		const at = a.find(ids[i])!;
		a.view.dispatch(a.state.tr.delete(at.pos + 1, at.pos + 1 + at.node.content.size));
	}, SCENE);
	await cursor(page, SCENE, 0);
}
const held = (page: Page) =>
	page.evaluate((i) => {
		const { a, ids } = window.bench;
		return a.find(ids[i])!.node.content.toString().replace(/^<|>$/g, '');
	}, SCENE);

test('pasted from Word', async ({ page }) => {
	await empty(page);
	await paste(
		page,
		`<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><style>p{color:red}</style></head><body>
<!--StartFragment--><h1 style="mso-style-next:Normal"><b>A Title<o:p></o:p></b></h1>
<p class=MsoNormal style='text-indent:.5in;font-family:"Times New Roman"'><span style='font-size:12.0pt'>It was <i style='mso-bidi-font-style:normal'>late</i>, and <b>cold</b>.<o:p></o:p></span></p>
<p class=MsoNormal><o:p>&nbsp;</o:p></p>
<p class=MsoListParagraph style='mso-list:l0 level1 lfo1'><![if !supportLists]><span style='mso-list:Ignore'>&middot;<span>&nbsp;&nbsp; </span></span><![endif]>First</p>
<p class=MsoListParagraph style='mso-list:l0 level2 lfo1'><span style='mso-list:Ignore'>1.<span>&nbsp; </span></span>Inner</p>
<p class=MsoListParagraph style='mso-list:l0 level1 lfo1'><span style='mso-list:Ignore'>&middot;<span>&nbsp; </span></span>Second</p>
<p class=MsoNormal align=center>* * *</p>
<p class=MsoNormal><span style='display:none'>hidden</span>The end.</p><!--EndFragment--></body></html>`
	);
	expect(await held(page)).toBe(
		'heading("A Title"), paragraph("It was ", italic("late"), ", and ", bold("cold"), "."), ' +
			'bulletList(listItem(paragraph("First"), orderedList(listItem(paragraph("Inner")))), listItem(paragraph("Second"))), ' +
			'horizontalRule, paragraph("The end.")'
	);
	await agree(page);
});

test('pasted from Google Docs', async ({ page }) => {
	await empty(page);
	await paste(
		page,
		`<meta charset='utf-8'><b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr" style="line-height:1.38;text-indent: 36pt;"><span style="font-size:11pt;font-weight:400;font-style:normal;">She said </span><span style="font-size:11pt;font-weight:400;font-style:italic;">no</span><span style="font-weight:700;">.</span></p><br /><p dir="ltr"><span style="font-weight:400">Then </span><a href="https://example.com/" style="text-decoration:none;"><span style="text-decoration:underline;">left</span></a><span>.</span></p></b><br class="Apple-interchange-newline">`
	);
	const now = await held(page);
	expect(now).toContain('paragraph("She said ", italic("no"), bold("."))');
	expect(now).toContain('paragraph("Then ", link("left"), ".")');
	expect(now.match(/paragraph/g)).toHaveLength(2);
	await agree(page);
});

test('pasted from a hostile page', async ({ page }) => {
	await empty(page);
	let asked = 0;
	page.on('request', (r) => (/evil|example/.test(r.url()) ? asked++ : 0));
	await paste(
		page,
		`<div onclick="window.hit=1"><img src="https://evil.example/x.png" onerror="window.hit=1"><script>window.hit=1</script>
		<a href="javascript:window.hit=1">click</a> <span style="color:red;background:url(https://evil.example/y)">red</span>
		<iframe src="https://evil.example/"></iframe><section data-id="x"><p>inside</p></section></div>`
	);
	const now = await held(page);
	expect(now).toContain('click');
	expect(now).toContain('red');
	expect(now).toContain('inside');
	expect(now).not.toMatch(/link|image|section/);
	await page.waitForTimeout(300);
	expect(asked).toBe(0);
	expect(await page.evaluate(() => (window as unknown as { hit?: number }).hit)).toBeUndefined();
	await agree(page);
});

test('plain text comes in as paragraphs', async ({ page }) => {
	await empty(page);
	await paste(page, '', 'One.\n\nTwo.\nThree.');
	expect(await text(page, SCENE)).toMatch(/^One\.\|+Two\.\|Three\.$/);
	await agree(page);
});
