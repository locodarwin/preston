// The larger drawing editor: groups, layers, exact numbers and colors on a desktop; two windows
// that draw in one drawing, one of them without a connection; and looking at a drawing and
// moving a shape on a phone. Then curves, saving as a file, and an SVG file from elsewhere.
import { readFile } from 'node:fs/promises';
import { expect, test, type Locator, type Page } from './test';
import { axe } from './axe';
import { apiCall, noteAt, openNote, OWNER } from './helpers';

test.use({ storageState: OWNER });

interface Row {
	id: string;
	kind: string;
	text: string;
	box: { x: number; y: number; w: number; h: number };
	style: Record<string, unknown>;
	deleted_at: string | null;
}
async function rows(page: Page, ws: string): Promise<Row[]> {
	const res = await apiCall(page, 'GET', `/notebooks/${ws}/drawing-shapes?limit=200`);
	return (res.body.items as Row[]).filter((s) => !s.deleted_at);
}

async function drawing(page: Page) {
	await page.goto('/');
	const made = await apiCall(page, 'POST', '/notebooks', { name: `Drawing ${Date.now()}` });
	const ws: string = made.body.id;
	const note = await openNote(page, ws);
	await page.getByLabel('Note', { exact: true }).click();
	await page.keyboard.type('/draw');
	await page.getByRole('option', { name: 'Drawing' }).click();
	await page
		.getByRole('dialog', { name: 'Insert a drawing' })
		.getByRole('button', { name: /Flowchart/ })
		.click();
	const editor = page.getByRole('dialog', { name: 'Edit Flowchart' });
	await expect(editor).toBeVisible();
	await expect.poll(async () => (await rows(page, ws)).length).toBe(7);
	return { ws, note, editor, stage: editor.getByRole('application') };
}
const look = async (page: Page, name: string) => {
	if (!process.env.LOOK) return;
	for (const colorScheme of ['dark', 'light'] as const) {
		await page.emulateMedia({ colorScheme });
		await page.waitForTimeout(300);
		await page.screenshot({ path: `${process.env.LOOK}/${name}-${colorScheme}.png` });
	}
};
const number = (editor: Locator, label: string) => editor.getByLabel(label, { exact: true });

test('groups, layers, exact numbers, colors and more shapes', async ({ page, isMobile }) => {
	test.skip(isMobile, 'drawn with a mouse at the desktop width');
	const { ws, editor, stage } = await drawing(page);
	const find = async (text: string) => (await rows(page, ws)).find((s) => s.text === text)!;

	// Two shapes become a group, which moves as one by its numbers.
	const start = await find('Start');
	const asked = await find('Approved?');
	await stage.getByRole('button', { name: 'Box: Start' }).click();
	await stage.getByRole('button', { name: 'Diamond: Approved?' }).click({ modifiers: ['Shift'] });
	await page.keyboard.press('Control+g');
	const group = stage.getByRole('button', { name: 'Group', exact: true });
	await expect(group).toHaveAttribute('aria-pressed', 'true');
	const x = number(editor, 'X');
	const was = Number(await x.inputValue());
	await x.fill(String(was + 40));
	await x.press('Enter');
	await expect.poll(async () => (await find('Start')).box.x).toBe(start.box.x + 40);
	await expect.poll(async () => (await find('Approved?')).box.x).toBe(asked.box.x + 40);
	await number(editor, 'See-through').fill('50');
	await number(editor, 'See-through').press('Enter');
	await expect
		.poll(async () => (await rows(page, ws)).find((s) => s.kind === 'group')?.style.opacity)
		.toBe(0.5);

	// It is named in the list, and opened with a double click.
	const list = editor.getByRole('list', { name: 'Layers' });
	await list.getByRole('button', { name: 'Group', exact: true }).focus();
	await page.keyboard.press('F2');
	await page.keyboard.type('Asking');
	await page.keyboard.press('Enter');
	await expect(stage.getByRole('button', { name: 'Group: Asking' })).toBeVisible();
	await look(page, 'editor-group');
	await stage.getByText('Approved?').dblclick();
	await expect(editor.getByRole('heading', { name: 'Diamond' })).toBeVisible();
	await number(editor, 'Turn').fill('30');
	await number(editor, 'Turn').press('Enter');
	await expect.poll(async () => (await find('Approved?')).style.turn).toBe(30);

	// Any color. The field for one is the browser's own.
	await editor.getByLabel('Any fill color').fill('#ff8800');
	await expect.poll(async () => (await find('Approved?')).style.fill).toBe('#ff8800');

	// A new layer takes what is drawn next, and hides it.
	await editor.getByRole('button', { name: 'New layer' }).click();
	await expect(list.getByRole('button', { name: 'Layer 2, a layer' })).toBeVisible();
	await editor.getByRole('button', { name: 'More shapes' }).click();
	await editor.getByRole('button', { name: 'Star', exact: true }).click();
	const area = (await stage.boundingBox())!;
	await page.mouse.click(area.x + area.width * 0.15, area.y + area.height * 0.2);
	const star = stage.getByRole('button', { name: 'Star', exact: true });
	await expect(star).toBeVisible();
	await look(page, 'editor-layers');
	await axe(page);
	await list.getByRole('button', { name: 'Hide Layer 2' }).click();
	await expect(star).toBeHidden();
	await expect
		.poll(async () => {
			const all = await rows(page, ws);
			const layer = all.find((s) => s.style.name === 'Layer 2');
			return [layer?.style.hidden, all.find((s) => s.kind === 'star')?.style.in === layer?.id];
		})
		.toEqual([true, true]);

	// Dragged onto the first layer's name, the group stays, and undo goes all the way back.
	const undo = editor.getByRole('button', { name: 'Undo' });
	while (await undo.isEnabled()) await undo.click();
	await expect.poll(async () => (await rows(page, ws)).length).toBe(7);
	expect(await find('Approved?')).toMatchObject({ box: asked.box, style: asked.style });
});

test('two windows draw in one drawing, one without a connection, and nothing is lost', async ({
	page,
	context,
	isMobile
}) => {
	test.skip(isMobile, 'drawn with a mouse at the desktop width');
	const { ws, note, editor, stage } = await drawing(page);
	const other = await context.newPage();
	await other.goto(noteAt(ws, note));
	const embed = other.getByLabel('Note', { exact: true }).locator('.drawing-embed');
	await embed.hover();
	await embed.getByRole('button', { name: 'Edit' }).click();
	const theirs = other.getByRole('dialog', { name: 'Edit Flowchart' });
	const theirStage = theirs.getByRole('application');
	await expect(theirStage.getByRole('button', { name: 'Box: Start' })).toBeVisible();

	// This window loses its connection and goes on drawing; the other groups the same shape.
	await page.evaluate(() => {
		const w = window as unknown as { realFetch: typeof fetch; cut: boolean };
		w.realFetch = window.fetch;
		window.fetch = (...a) => (w.cut ? Promise.reject(new TypeError('cut')) : w.realFetch(...a));
		w.cut = true;
	});
	await stage.getByRole('button', { name: 'Box: Start' }).click();
	await page.keyboard.press('ArrowRight');
	await editor.getByRole('button', { name: 'Ellipse' }).click();
	const area = (await stage.boundingBox())!;
	await page.mouse.click(area.x + area.width * 0.15, area.y + area.height * 0.2);
	await expect(stage.getByRole('button', { name: 'Ellipse', exact: true })).toBeVisible();

	await theirStage.getByRole('button', { name: 'Diamond: Approved?' }).click();
	await theirs.getByRole('button', { name: 'Green fill' }).click();
	await theirs.getByRole('button', { name: 'Sticky note' }).click();
	const there = (await theirStage.boundingBox())!;
	await other.mouse.click(there.x + there.width * 0.8, there.y + there.height * 0.2);
	await other.keyboard.type('Theirs');
	await other.keyboard.press('Enter');
	await expect.poll(async () => (await rows(page, ws).catch(() => [])).length).toBeLessThan(9);

	await page.evaluate(() => {
		(window as unknown as { cut: boolean }).cut = false;
		window.dispatchEvent(new Event('online'));
	});
	for (const s of [stage, theirStage]) {
		await expect(s.getByRole('button', { name: 'Sticky note: Theirs' })).toBeVisible();
		await expect(s.getByRole('button', { name: 'Ellipse', exact: true })).toBeVisible();
	}
	await expect.poll(async () => (await rows(page, ws)).length).toBe(9);
	expect((await rows(page, ws)).find((s) => s.text === 'Approved?')!.style.fill).toBe('green');
});

test('what two write in one shape is there of both, and in one the other deletes it is kept', async ({
	page,
	browser,
	isMobile
}) => {
	test.skip(isMobile, 'drawn with a mouse at the desktop width');
	const { ws, note, stage } = await drawing(page);
	const other = await (await browser.newContext({ storageState: OWNER })).newPage();
	await other.goto(noteAt(ws, note));
	const embed = other.getByLabel('Note', { exact: true }).locator('.drawing-embed');
	await embed.hover();
	await embed.getByRole('button', { name: 'Edit' }).click();
	const theirStage = other.getByRole('dialog', { name: 'Edit Flowchart' }).getByRole('application');
	const start = (s: Locator) => s.getByRole('button', { name: /^Box: .*Start/ });
	const words = async () => (await rows(page, ws)).find((s) => /Start/.test(s.text))?.text;
	const write = async (p: Page, s: Locator, key: string) => {
		await start(s).dblclick();
		await expect(p.getByLabel('Words in the shape')).toBeFocused();
		await p.keyboard.press(key);
	};
	await write(page, stage, 'End');
	await write(other, theirStage, 'Home');
	await Promise.all([
		page.keyboard.type(' at the harbor', { delay: 60 }),
		other.keyboard.type('Now: ', { delay: 150 })
	]);
	await expect.poll(words).toBe('Now: Start at the harbor');
	await page.keyboard.press('Enter');
	await other.keyboard.press('Enter');
	await expect(start(stage)).toHaveAccessibleName('Box: Now: Start at the harbor');
	// Undo takes back only one's own.
	await page.keyboard.press('ControlOrMeta+z');
	await expect.poll(words).toBe('Now: Start');

	await write(page, stage, 'End');
	await page.keyboard.type(' with the ropes');
	await start(theirStage).click();
	await other.keyboard.press('Delete');
	await expect(start(stage)).toBeHidden();
	await expect(page.getByText(/kept in Recovered text/).first()).toBeAttached();
	await page.goto('/recovered');
	await expect(page.locator('#main')).toContainText('Now: Start with the ropes');
	await expect(page.locator('#main')).toContainText('The shape it was in was deleted');
	await other.context().close();
});

test('on a phone: a drawing is looked at, and a shape moved', async ({ page, isMobile }) => {
	test.skip(!isMobile, 'the phone');
	const { ws, editor, stage } = await drawing(page);
	const at = (await stage.getByRole('button', { name: 'Diamond: Approved?' }).boundingBox())!;
	const before = (await rows(page, ws)).find((s) => s.text === 'Approved?')!.box;
	const [x, y] = [at.x + at.width / 2, at.y + at.height / 2];
	await stage.evaluate(
		async (el, [x, y]) => {
			const send = (type: string, dx: number) =>
				(type === 'pointerdown' ? document.elementFromPoint(x, y)! : el).dispatchEvent(
					new PointerEvent(type, {
						...{ bubbles: true, pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0 },
						...{ clientX: x + dx, clientY: y }
					})
				);
			el.setPointerCapture = () => {};
			send('pointerdown', 0);
			for (let i = 1; i <= 10; i++) send('pointermove', i * 4);
			send('pointerup', 40);
		},
		[x, y]
	);
	await expect
		.poll(async () => (await rows(page, ws)).find((s) => s.text === 'Approved?')!.box.x)
		.toBeGreaterThan(before.x + 20);
	await look(page, 'editor-phone');

	await editor.getByRole('button', { name: 'Layers' }).click();
	await expect(editor.getByRole('list', { name: 'Layers' })).toBeVisible();
	await look(page, 'editor-phone-layers');
	await axe(page);
	await editor.getByRole('button', { name: 'Layers' }).click();
	const width = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
	expect(width).toBeLessThanOrEqual(0);
	await editor.getByRole('button', { name: 'Done' }).click();
	await expect(editor).toBeHidden();
});

test('a curve is drawn, and its points moved, added and smoothed', async ({ page, isMobile }) => {
	test.skip(isMobile, 'drawn with a mouse at the desktop width');
	const { ws, editor, stage } = await drawing(page);
	const area = (await stage.boundingBox())!;
	const at = (x: number, y: number) => [area.x + x, area.y + y] as const;
	await editor.getByRole('button', { name: 'Curve', exact: true }).click();
	await page.mouse.click(...at(80, 520));
	await page.mouse.click(...at(160, 460));
	await page.mouse.click(...at(240, 520));
	await page.keyboard.press('Enter');
	const curve = async () => (await rows(page, ws)).find((s) => s.kind === 'path');
	await expect.poll(async () => !!(await curve())).toBe(true);
	const drawn = (await curve())!;

	await page.keyboard.press('Enter');
	const points = stage.getByRole('group', { name: 'Points of the curve' });
	await expect(points.getByRole('button', { name: /^Point/ })).toHaveCount(3);
	const last = (await points.getByRole('button', { name: /^Point 3/ }).boundingBox())!;
	await page.mouse.move(last.x + last.width / 2, last.y + last.height / 2);
	await page.mouse.down();
	await page.mouse.move(last.x + 60, last.y + 40, { steps: 5 });
	await page.mouse.up();
	await expect.poll(async () => (await curve())!.box.w).toBeGreaterThan(drawn.box.w + 20);

	await points.getByRole('button', { name: /^Point 2/ }).focus();
	await look(page, 'editor-curve');
	await axe(page);
	await page.keyboard.press('Enter');
	await expect(points.getByRole('button', { name: 'Point 2 of 3, corner' })).toBeVisible();
	await editor.getByRole('button', { name: 'Add a point' }).click();
	await expect(points.getByRole('button', { name: /^Point/ })).toHaveCount(4);
	await points.getByRole('button', { name: /^Point 3/ }).focus();
	await page.keyboard.press('Delete');
	await expect(points.getByRole('button', { name: /^Point/ })).toHaveCount(3);
	await page.keyboard.press('Escape');
	await expect(points).toBeHidden();
	await expect(editor).toBeVisible();
});

test('an SVG file that is too much is not opened, and the page goes on', async ({ page }) => {
	await page.goto('/');
	const made = await apiCall(page, 'POST', '/notebooks', { name: `Drawing ${Date.now()}` });
	await openNote(page, made.body.id);
	await page.getByLabel('Note', { exact: true }).click();
	await page.keyboard.type('/draw');
	await page.getByRole('option', { name: 'Drawing' }).click();
	const svg = (inside: string) => ({
		name: 'Shed.svg',
		mimeType: 'image/svg+xml',
		buffer: Buffer.from(
			`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 90 90">${inside}</svg>`
		)
	});
	const input = page.getByLabel('SVG file', { exact: true });
	const outline = `<path id="t" d="M0 0${'h1v1'.repeat(2400)}"/>`;
	await input.setInputFiles(svg(outline + '<use href="#t"/>'.repeat(24_000)));
	await expect(
		page.getByRole('paragraph').filter({ hasText: 'This SVG is too large to open here.' })
	).toBeVisible();
	// The next one is opened as if nothing had been.
	await input.setInputFiles(svg('<circle id="Pump" cx="40" cy="40" r="30" fill="#d6f5dd"/>'));
	const editor = page.getByRole('dialog', { name: 'Edit Shed' });
	await expect(editor.getByRole('application').getByRole('button', { name: /Pump/ })).toBeVisible();
});

const HOSTILE = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" viewBox="0 0 700 420" onload="top.ran=1">
<script>top.ran=1;localStorage.ran=1</script><style>@import url(https://evil.example/a.css);.roof{fill:#f2edc8}</style>
<defs><linearGradient id="g"><stop stop-color="#d6ecff"/><stop offset="1" stop-color="#2070d0"/></linearGradient></defs>
<g inkscape:groupmode="layer" inkscape:label="Shed"><path id="Roof" class="roof" stroke="#445" stroke-width="2" d="M100 200L220 90L340 200Z"/><rect id="Walls" x="120" y="200" width="200" height="180" fill="#f3f5f4" stroke="#445" stroke-width="2"/></g>
<g inkscape:groupmode="layer" inkscape:label="Water"><a href="https://evil.example/"><ellipse id="Pump" cx="600" cy="320" rx="40" ry="40" fill="#d6f5dd" stroke="#445"/></a>
<rect id="Barrel" x="430" y="240" width="90" height="130" fill="url(#g)" onclick="top.ran=1"/><a xlink:href="javascript:top.ran=1"><text x="380" y="180" font-style="italic" font-size="18">Rain runs this way</text></a></g>
<image href="https://evil.example/p.png" width="9" height="9"/><foreignObject width="9" height="9"><iframe xmlns="http://www.w3.org/1999/xhtml" src="https://evil.example/d"/></foreignObject></svg>`;

test('an SVG file from elsewhere is opened, changed and saved, and nothing in it runs or loads', async ({
	page,
	context,
	isMobile
}) => {
	const asked: string[] = [];
	context.on('request', (r) => void (r.url().includes('evil') && asked.push(r.url())));
	await page.goto('/');
	const made = await apiCall(page, 'POST', '/notebooks', { name: `Drawing ${Date.now()}` });
	const ws: string = made.body.id;
	await openNote(page, ws);
	await page.getByLabel('Note', { exact: true }).click();
	await page.keyboard.type('/draw');
	await page.getByRole('option', { name: 'Drawing' }).click();
	const file = { name: 'Shed plan.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(HOSTILE) };
	await page.getByLabel('SVG file', { exact: true }).setInputFiles(file);
	const editor = page.getByRole('dialog', { name: 'Edit Shed plan' });
	const stage = editor.getByRole('application');
	const about = editor.getByRole('region', { name: 'About the file' });
	await expect(about).toContainText('This SVG came from elsewhere.');
	await expect(about).toContainText('You can move it, but not edit it.');
	await about.getByRole('button', { name: 'What was removed' }).click();
	await expect(about).toContainText('a link to another site: What');
	await look(page, `editor-opened${isMobile ? '-phone' : ''}`);
	await axe(page);
	await about.getByRole('button', { name: 'Close this message' }).click();
	await expect(about).toBeHidden();
	const barrel = stage.getByRole('button', { name: /Barrel/ });
	await expect(barrel.locator('image')).toBeVisible();

	if (!isMobile) {
		await stage.getByRole('button', { name: /Roof/ }).click();
		await editor.getByRole('button', { name: 'Green fill' }).click();
		await expect
			.poll(async () => (await rows(page, ws)).find((s) => s.style.name === 'Roof')!.style.fill)
			.toBe('green');
		await page.keyboard.press('Escape');
		await look(page, 'editor-opened-changed');
	}
	for (const kind of ['SVG', 'PNG']) {
		await editor.getByRole('button', { name: 'Save as' }).click();
		const saved = page.waitForEvent('download');
		await editor
			.getByRole('group', { name: 'Save as' })
			.getByRole('button', { name: kind })
			.click();
		const download = await saved;
		expect(download.suggestedFilename()).toBe(`Shed plan.${kind.toLowerCase()}`);
		const bytes = await readFile(await download.path());
		if (kind === 'PNG') {
			expect(bytes.subarray(1, 4).toString()).toBe('PNG');
			expect(bytes.length).toBeGreaterThan(5000);
			continue;
		}
		const text = bytes.toString();
		expect(text).toContain('data:image/svg+xml;base64,');
		expect(text).not.toMatch(/evil|script|onload|onclick|var\(|oklch/);
		// Opened by itself, as a page of its own, it does nothing either.
		const tab = await context.newPage();
		await tab.setContent(text);
		await expect(tab.locator('svg')).toBeVisible();
		await tab.close();
	}
	const ran = () => [(window as { ran?: 1 }).ran ?? null, localStorage.getItem('ran')];
	expect(await page.evaluate(ran)).toEqual([null, null]);
	expect(asked).toEqual([]);

	// Dropped on the drawing, it goes in as one group.
	if (isMobile) return;
	const count = (await rows(page, ws)).length;
	const data = await page.evaluateHandle((text) => {
		const dt = new DataTransfer();
		dt.items.add(new File([text], 'Another shed.svg', { type: 'image/svg+xml' }));
		return dt;
	}, HOSTILE);
	const area = (await stage.boundingBox())!;
	const over = { dataTransfer: data, clientX: area.x + 200, clientY: area.y + 200 };
	await stage.dispatchEvent('dragover', over);
	await stage.dispatchEvent('drop', over);
	await expect(editor.getByRole('heading', { name: 'Group: Another shed' })).toBeVisible();
	await expect.poll(async () => (await rows(page, ws)).length).toBeGreaterThan(count + 6);
	await editor.getByRole('button', { name: 'Undo' }).click();
	await expect.poll(async () => (await rows(page, ws)).length).toBe(count);
	expect(asked).toEqual([]);
});
