// Word and Excel files in Files: shown as pages and as sheets, in the browser alone. They
// are anyone's, so nothing in one runs, fetches anything or holds the page up.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type Page } from './test';
import { axe } from './axe';
import { controlled, newPerson, pngBuffer, SIGNED_OUT } from './helpers';
import { SERVER } from '../playwright.config';
import { slowWord } from '../src/lib/files/slowFixture';
import {
	drawing,
	excelFile,
	HEAD,
	p,
	rels,
	WORD,
	wordFile,
	type Rel
} from '../src/lib/files/officeFixture';

/** Someone new with these files, and a way to open each. */
async function withFiles(
	browser: import('@playwright/test').Browser,
	files: Record<string, Uint8Array>,
	options: import('@playwright/test').BrowserContextOptions = {}
) {
	const { page, context, notebook } = await newPerson(
		() => browser.newContext({ ...SIGNED_OUT, ...options }),
		'Vera'
	);
	for (const [name, data] of Object.entries(files)) {
		const up = await page.request.post(`/api/v1/notebooks/${notebook.id}/file-uploads`, {
			headers: { Origin: SERVER },
			multipart: {
				file: { name, mimeType: 'application/octet-stream', buffer: Buffer.from(data) }
			}
		});
		expect(up.status()).toBeLessThan(300);
	}
	const list = async () => {
		await page.goto(`/files?ws=${notebook.id}`);
		return (name: string) => page.locator('#main').getByRole('button', { name }).first();
	};
	const open = async (name: string) => {
		await (await list())(name).click();
		await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
	};
	return { page, context, list, open };
}

const paper = (page: Page) => page.frameLocator('iframe');
const PAGE =
	'<w:sectPr><w:headerReference w:type="default" r:id="head"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>';
const BREAK = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
const link = (id: string, text: string) =>
	`<w:p><w:hyperlink r:id="${id}"><w:r><w:t>${text}</w:t></w:r></w:hyperlink></w:p>`;

const report = () =>
	wordFile(
		p('Harbor report', '<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>') +
			p('Two boats came in.') +
			`<w:p>${drawing('pic')}</w:p>` +
			`<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc>${p('Tides')}</w:tc><w:tc>${p('Boats')}</w:tc></w:tr></w:tbl>` +
			link('web', 'The harbor page') +
			link('bad', 'A trick') +
			'<w:p><w:hyperlink w:anchor="end"><w:r><w:t>To the end</w:t></w:r></w:hyperlink></w:p>' +
			BREAK +
			'<w:p><w:bookmarkStart w:id="1" w:name="end"/><w:r><w:t>The last words</w:t></w:r></w:p>' +
			PAGE,
		[
			['head', 'header', 'header1.xml'],
			['styles', 'styles', 'styles.xml'],
			['pic', 'image', 'media/a.png'],
			['web', 'hyperlink', 'https://harbor.example/', true],
			['bad', 'hyperlink', 'javascript:document.title=1', true]
		],
		{
			'word/header1.xml': `${HEAD}<w:hdr ${WORD}>${p('Harbor office')}</w:hdr>`,
			'word/styles.xml': `${HEAD}<w:styles ${WORD}><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style></w:styles>`,
			'word/media/a.png': pngBuffer(40, 40)
		}
	);

const SUMS =
	'<sheetData><row><c t="s" s="1"><v>0</v></c><c t="s" s="1"><v>1</v></c></row><row><c t="s"><v>2</v></c><c s="3"><v>1234.5</v></c></row></sheetData><hyperlinks><hyperlink ref="A2" r:id="x" xmlns:r="x"/></hyperlinks>';
const costs = () =>
	excelFile(
		[
			{ name: 'Sums', xml: SUMS },
			{ name: 'Later', xml: '<sheetData><row><c><v>7</v></c></row></sheetData>' }
		],
		['Boat', 'Cost', 'Marigold']
	);

test('a Word file is shown as its pages, or as text across the view', async ({
	browser,
	isMobile
}) => {
	const { page, open } = await withFiles(
		browser,
		{ 'Report.docx': report() },
		isMobile ? { viewport: { width: 412, height: 839 } } : {}
	);
	await open('Report.docx');
	const doc = paper(page);
	const pages = doc.locator('section.docx');
	const toggle = page.getByRole('button', { name: 'Page view' });
	await expect(doc.getByText('Two boats came in.')).toBeVisible();
	// A phone starts with the text at its own width.
	await expect(toggle).toHaveAttribute('aria-pressed', String(!isMobile));
	if (isMobile) {
		await expect(pages).toHaveCount(1);
		await toggle.click();
	}
	await expect(pages).toHaveCount(2);
	await expect(doc.getByText('Harbor office')).toHaveCount(2);
	await expect(doc.getByRole('cell', { name: 'Tides' })).toBeVisible();
	await expect
		.poll(() => doc.locator('img').evaluate((i: HTMLImageElement) => i.naturalWidth))
		.toBe(40);
	// Nothing runs off the side.
	expect(
		await doc.locator('html').evaluate((el) => el.scrollWidth - el.clientWidth)
	).toBeLessThanOrEqual(1);
	await axe(page);
	await toggle.click();
	await expect(pages).toHaveCount(1);
	await expect(doc.getByText('Two boats came in.')).toBeVisible();
	await page.context().close();
});

test('columns, narrow cells and a large first letter are as the Word file has them', async ({
	browser,
	isMobile
}) => {
	test.skip(isMobile, 'a phone has the text across the view');
	const size = '<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1440" w:right="1440"/>';
	const words = p('The harbor was quiet. '.repeat(12)).repeat(12);
	const cell = (w: number, text: string) =>
		`<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/></w:tcPr>${p(text)}</w:tc>`;
	const first =
		'<w:p><w:pPr><w:framePr w:dropCap="drop" w:lines="2"/></w:pPr><w:r><w:t>L</w:t></w:r></w:p>';
	const { page, open } = await withFiles(browser, {
		'Plain.docx': wordFile(
			words +
				first +
				`<w:tbl><w:tblPr><w:tblW w:w="4300" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="300"/><w:gridCol w:w="4000"/></w:tblGrid><w:tr>${cell(300, '7')}${cell(4000, 'Boats')}</w:tr></w:tbl><w:sectPr>${size}</w:sectPr>`
		),
		'Three.docx': wordFile(`${words}<w:sectPr>${size}<w:cols w:num="3" w:space="720"/></w:sectPr>`)
	});
	/** Where the lines of the text begin, and how wide its page is, before it is made to fit the view. */
	const lines = () =>
		paper(page)
			.locator('section.docx')
			.evaluate((s) => {
				const long = [...s.querySelectorAll('article > p')].filter(
					(p) => p.textContent.length > 99
				);
				const all = long.flatMap((p) => [...p.getClientRects()]);
				return {
					begin: new Set(all.map((r) => Math.round(r.left))).size,
					share: all[0].width / s.getBoundingClientRect().width
				};
			});
	await open('Plain.docx');
	await expect(paper(page).getByText('Boats')).toBeVisible();
	const plain = await lines();
	expect(plain.begin).toBe(1);
	// Six and a half inches of eight and a half.
	expect(plain.share).toBeCloseTo(6.5 / 8.5, 1);
	const wide = (name: string) =>
		paper(page)
			.getByRole('cell', { name, exact: true })
			.evaluate((el: HTMLElement) => el.offsetWidth);
	expect(await wide('7')).toBeLessThan(40);
	expect(await wide('Boats')).toBeGreaterThan(200);
	const letter = paper(page).getByText('L', { exact: true });
	expect(await letter.evaluate((el) => el.closest('p')!.offsetWidth)).toBeLessThan(40);

	await open('Three.docx');
	await expect(paper(page).getByText('The harbor was quiet.').first()).toBeVisible();
	expect((await lines()).begin).toBe(3);
	await page.context().close();
});

test('links in a Word file lead to the web, email or a place in it, and nowhere else', async ({
	browser
}) => {
	const { page, open } = await withFiles(browser, { 'Report.docx': report() });
	await open('Report.docx');
	const doc = paper(page);
	const web = doc.getByRole('link', { name: 'The harbor page' });
	await expect(web).toHaveAttribute('href', 'https://harbor.example/');
	await expect(web).toHaveAttribute('target', '_blank');
	await expect(web).toHaveAttribute('rel', 'noopener noreferrer');
	await expect(doc.getByText('A trick')).toBeVisible();
	await expect(doc.getByRole('link', { name: 'A trick' })).toHaveCount(0);
	await doc.getByRole('link', { name: 'To the end' }).click();
	await expect(doc.getByText('The last words')).toBeInViewport();
	await expect(doc.getByText('Two boats came in.')).toBeAttached();
	await expect(page.getByRole('heading', { name: 'Report.docx', level: 1 })).toBeVisible();
	await page.context().close();
});

test('nothing in a Word file is fetched from anywhere, and nothing in it runs', async ({
	browser
}) => {
	const asked: string[] = [];
	const elsewhere = createServer((req, res) => {
		asked.push(req.url ?? '');
		res.end('x');
	});
	await new Promise<void>((ok) => elsewhere.listen(0, '127.0.0.1', ok));
	const at = `http://127.0.0.1:${(elsewhere.address() as AddressInfo).port}`;
	const css = `red;background:url(${at}/css.png)} @import url(${at}/import.css); @font-face{font-family:x;src:url(${at}/a.woff2)} *{font-family:x;background-image:url(${at}/all.png)} a{`;
	const outside: Rel[] = [
		['pic', 'image', `${at}/pic.png`, true],
		['alt', 'aFChunk', `${at}/alt.html`, true],
		['altIn', 'aFChunk', 'alt.html'],
		['tpl', 'attachedTemplate', `${at}/tpl.dotm`, true],
		['css', 'styles', 'styles.xml'],
		['fonts', 'fontTable', 'fontTable.xml'],
		['set', 'settings', 'settings.xml'],
		['ole', 'oleObject', `${at}/ole.bin`, true],
		['frame', 'frame', `${at}/frame.html`, true]
	];
	const { page, open } = await withFiles(browser, {
		'Trap.docx': wordFile(
			p('Still shown') +
				`<w:p>${drawing('pic')}${drawing('pic', 'link')}</w:p>` +
				'<w:altChunk r:id="alt"/><w:altChunk r:id="altIn"/>' +
				`<w:p><w:r><w:rPr><w:color w:val="${css}"/><w:rFonts w:ascii="x; src: url(${at}/font.woff)"/></w:rPr><w:t>Colors</w:t></w:r></w:p>` +
				`<w:p><w:r><w:pict><v:shape style="width:9pt;height:9pt;background:url(${at}/vml.png)"><v:imagedata r:id="pic" src="${at}/vml2.png"/></v:shape></w:pict></w:r></w:p>`,
			outside,
			{
				'word/alt.html': `<img src="${at}/inner.png"><script>top.document.title="ran"</script>`,
				'word/styles.xml': `${HEAD}<w:styles ${WORD}><w:style w:type="paragraph" w:default="1" w:styleId="a"><w:rPr><w:color w:val="${css}"/></w:rPr></w:style></w:styles>`,
				'word/fontTable.xml': `${HEAD}<w:fonts ${WORD}><w:font w:name="x"><w:embedRegular r:id="f"/></w:font></w:fonts>`,
				'word/_rels/fontTable.xml.rels': rels([['f', 'font', `${at}/f.odttf`, true]]),
				'word/settings.xml': `${HEAD}<w:settings ${WORD}><w:attachedTemplate r:id="t"/></w:settings>`,
				'word/_rels/settings.xml.rels': rels([['t', 'attachedTemplate', `${at}/t.dotm`, true]])
			}
		)
	});
	const seen: string[] = [];
	page.on('request', (r) => seen.push(r.url()));
	await open('Trap.docx');
	const doc = paper(page);
	await expect(doc.getByText('Still shown')).toBeVisible();
	await page.waitForTimeout(500);
	expect(asked).toEqual([]);
	expect(seen.filter((u) => u.startsWith(at))).toEqual([]);

	// Were something to get as far as the frame, its own policy would stop it there, from
	// this server too, whatever the app's own allows.
	await expect(page.locator('iframe')).not.toHaveAttribute('sandbox', /allow-scripts/);
	const answered: string[] = [];
	page.on('response', (r) => answered.push(r.url()));
	await page.locator('iframe').evaluate((f: HTMLIFrameElement, at) => {
		const d = f.contentDocument!;
		for (const from of [at, `${location.origin}/api/v1/trap`]) {
			d.body.insertAdjacentHTML(
				'beforeend',
				`<img src="${from}/1"><iframe src="${from}/2"></iframe><object data="${from}/3"></object><video src="${from}/4"></video><link rel="stylesheet" href="${from}/5"><link rel="prefetch" href="${from}/6"><svg><image href="${from}/7"/><use href="${from}/8#a"/></svg><style>@import url(${from}/9);@font-face{font-family:trap;src:url(${from}/10)} b{font-family:trap;background:url(${from}/11);cursor:url(${from}/12),auto}</style><b>x</b><img src="x" onerror="top.document.title='ran'"><form action="${from}/13"></form>`
			);
			const s = d.createElement('script');
			s.textContent = 'top.document.title = "ran"';
			d.body.append(s);
			d.querySelectorAll('form').forEach((x) => x.submit());
		}
	}, at);
	await page.waitForTimeout(500);
	expect(asked).toEqual([]);
	expect(answered.filter((u) => u.startsWith(at) || u.includes('trap'))).toEqual([]);
	expect(await page.title()).not.toBe('ran');
	elsewhere.close();
	await page.context().close();
});

test('an Excel file shows its sheets, each a tab', async ({ browser }) => {
	const { page, open } = await withFiles(browser, { 'Costs.xlsx': costs() });
	await open('Costs.xlsx');
	await expect(page.getByRole('cell', { name: '1,234.50' })).toBeVisible();
	await expect(page.getByText('Marigold')).toBeVisible();
	// A link in it is text.
	await expect(page.getByRole('link', { name: 'Marigold' })).toHaveCount(0);
	await axe(page);
	const sums = page.getByRole('tab', { name: 'Sums' });
	await sums.focus();
	await page.keyboard.press('ArrowRight');
	await expect(page.getByRole('tab', { name: 'Later' })).toBeFocused();
	await expect(page.getByRole('cell', { name: '7', exact: true })).toBeVisible();
	await expect(page.getByText('Marigold')).toHaveCount(0);
	await page.context().close();
});

test('nothing of the rows that scroll shows over or between those that stay', async ({
	browser
}) => {
	const row = (i: number) => `<row><c t="s"><v>0</v></c><c><v>${i}</v></c></row>`;
	const xml = `<sheetData>${Array.from({ length: 500 }, (_, i) => row(i)).join('')}</sheetData>`;
	const { page, open } = await withFiles(browser, {
		'Rows.xlsx': excelFile([{ name: 'A', xml }], ['Boats'])
	});
	await open('Rows.xlsx');
	const table = page.getByRole('table');
	await expect(table).toContainText('Boats');
	const box = (await table.locator('..').boundingBox())!;
	// The letters and the first row, and not what comes under them.
	const clip = { x: box.x, y: box.y, width: 170, height: 46 };
	const through: number[] = [];
	for (let at = 2_000; at < 2_026; at += 1.5) {
		// Once as it is, and once with nothing under them: it looks the same.
		const looks: string[] = [];
		for (const hidden of [false, true]) {
			await table.evaluate(
				(t, { to, hidden }) => {
					t.parentElement!.scrollTop = to;
					for (const r of t.querySelectorAll<HTMLElement>('tbody tr:not(.first)'))
						r.style.visibility = hidden ? 'hidden' : '';
					return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
				},
				{ to: at, hidden }
			);
			looks.push((await page.screenshot({ clip })).toString('base64'));
		}
		if (looks[0] !== looks[1]) through.push(at);
	}
	expect(through).toEqual([]);
});

test('a file that is too large, locked or broken says so', async ({ browser, isMobile }) => {
	test.skip(isMobile, 'the same on a phone');
	const bomb = wordFile(p('a'.repeat(60 << 20)));
	const rows = `<row>${'<c><v>1</v></c>'.repeat(3)}</row>`.repeat(2_500);
	const { page, open } = await withFiles(browser, {
		'Bomb.docx': bomb,
		'Locked.docx': new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]),
		'Broken.docx': new TextEncoder().encode('no zip at all'),
		'Broken.xlsx': new TextEncoder().encode('no zip at all'),
		'Long.xlsx': excelFile([{ name: 'A', xml: `<sheetData>${rows}</sheetData>` }])
	});
	expect(bomb.length).toBeLessThan(1 << 20);
	await open('Bomb.docx');
	await expect(page.getByText('This file is too large to show here')).toBeVisible();
	await expect(page.getByText('Download it to open it.')).toBeVisible();
	await open('Locked.docx');
	await expect(page.getByText('This file has a password, or is of an old kind')).toBeVisible();
	for (const name of ['Broken.docx', 'Broken.xlsx']) {
		await open(name);
		await expect(page.getByText("Preston couldn't show this file")).toBeVisible();
	}
	await open('Long.xlsx');
	await expect(page.getByText('Showing 2,000 of 2,500 rows')).toBeVisible();
	await page.context().close();
});

test('Word and Excel files that were opened once open offline', async ({ browser, isMobile }) => {
	test.skip(isMobile, 'the same on a phone');
	const { page, context, open, list } = await withFiles(browser, {
		'Report.docx': report(),
		'Costs.xlsx': costs()
	});
	await controlled(page);
	const shown = async () => {
		await open('Report.docx');
		await expect(paper(page).getByText('Two boats came in.')).toBeVisible();
		await open('Costs.xlsx');
		await expect(page.getByText('Marigold')).toBeVisible();
	};
	await shown();
	await list();
	await context.setOffline(true);
	await shown();
	await context.close();
});

/** Opens each file and says how long the page stood still at most, in milliseconds. */
async function stops(
	page: Page,
	list: () => Promise<(name: string) => ReturnType<Page['locator']>>,
	names: string[]
) {
	const out: Record<string, number> = {};
	for (const name of names) {
		const row = (await list())(name);
		await expect(row).toBeVisible();
		await page.evaluate(() => {
			const w = window as never as { still: number };
			w.still = 0;
			let last = performance.now();
			setInterval(() => {
				const now = performance.now();
				w.still = Math.max(w.still, now - last);
				last = now;
			}, 10);
		});
		await row.click();
		await expect(async () => {
			const there =
				(await paper(page).locator('section.docx').count()) +
				(await page.getByRole('cell').count()) +
				(await page.getByText('This file is too large to show here').count());
			expect(there, name).toBeGreaterThan(0);
		}).toPass({ timeout: 20_000 });
		await page.waitForTimeout(700);
		// The timer has to have run after the last stop, or that stop would not be seen.
		out[name] = await page.evaluate(async () => {
			await new Promise((done) => setTimeout(done, 50));
			return Math.round((window as never as { still: number }).still);
		});
	}
	return out;
}
const over = (of: Record<string, number>, most: number) =>
	Object.entries(of).filter(([, ms]) => ms >= most);

const SLOW = Object.entries(slowWord);
const EACH = 10;
for (let at = 0; at < SLOW.length; at += EACH)
	test(`Word files made to be slow never hold the page up for long, ${at / EACH + 1}`, async ({
		browser,
		isMobile
	}) => {
		test.skip(isMobile, 'the same on a phone');
		test.slow();
		const files = Object.fromEntries(
			SLOW.slice(at, at + EACH).map(([name, make]) => [`${name}.docx`, make()])
		);
		files['Pictures.docx'] = wordFile(
			`<w:p>${drawing('i').repeat(12_000)}</w:p>`,
			[['i', 'image', 'i.png']],
			{ 'word/i.png': pngBuffer(2_000, 2_000) }
		);
		if (at) delete files['Pictures.docx'];
		const { page, list } = await withFiles(browser, files);
		expect(over(await stops(page, list, Object.keys(files)), 2_000)).toEqual([]);
		await page.context().close();
	});

test('Excel files made to be slow never hold the page up for long', async ({
	browser,
	isMobile
}) => {
	test.skip(isMobile, 'the same on a phone');
	test.slow();
	const seven = '<sheetData><row><c><v>7</v></c></row></sheetData>';
	const grid = (rows: number, columns: number, cell: string) =>
		`<sheetData>${`<row>${cell.repeat(columns)}</row>`.repeat(rows)}</sheetData>`;
	const files = {
		'Names.xlsx': excelFile([
			{ name: 'n'.repeat(20_000_000), xml: seven },
			{ name: 'm '.repeat(9_000_000), xml: seven }
		]),
		'Many names.xlsx': excelFile(
			Array.from({ length: 100 }, (_, i) => ({ name: i + ' word'.repeat(40_000), xml: seven }))
		),
		'Text.xlsx': excelFile(
			[{ name: 'A', xml: grid(2_000, 50, '<c t="s"><v>0</v></c>') }],
			['w '.repeat(260)]
		),
		'Formats.xlsx': excelFile([{ name: 'A', xml: grid(3_000, 200, '<c s="3"><v>1234.5</v></c>') }]),
		'Million.xlsx': excelFile([{ name: 'A', xml: grid(10_000, 100, '<c><v>1</v></c>') }])
	};
	const { page, list, open } = await withFiles(browser, files);
	expect(over(await stops(page, list, Object.keys(files)), 200)).toEqual([]);

	// Rows are there once they are scrolled to, to the last of them.
	await open('Text.xlsx');
	const rows = page.getByRole('table').getByRole('row');
	await expect(page.getByRole('cell').first()).toBeVisible();
	expect(await rows.count()).toBeLessThan(200);
	await page.getByRole('table').evaluate((t) => {
		const box = t.parentElement!;
		box.scrollTop = box.scrollHeight;
	});
	await expect(page.getByRole('rowheader', { name: '2000', exact: true })).toBeInViewport();
	expect(await rows.count()).toBeLessThan(400);
	await page.context().close();
});
