// A page of the bible settles at every window width: what its bar shows (the
// path, the toolbar), and the panel beside it, are worked out from the room
// there is, and must never change that room in turn. When they did, the page
// was drawn again every frame and could not be used at all.
import { expect, test, type Page } from '@playwright/test';
import { makeNote, newOwner, openNote } from './helpers';

// Scroll bars that take room, as on most computers. The test browser hides them.
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });
test.skip(({ isMobile }) => !!isMobile, 'a phone has one width, and no toolbar in the bar');

const WORDS =
	'The light is lit an hour before dusk and trimmed twice in the night, and whoever has the watch writes it down. ';

/**
 * How the page is laid out at this width, once it has had a few frames to
 * settle: what shows, and whether it still moves from one frame to the next.
 */
async function at(page: Page, width: number, height: number) {
	await page.setViewportSize({ width, height });
	return page.evaluate(async () => {
		const frame = () => new Promise((done) => requestAnimationFrame(done));
		const leaf = document.querySelector<HTMLElement>('.leaf')!;
		const places = () =>
			[leaf, ...leaf.querySelectorAll('.bar *, .doc, .side')]
				.map((el) => {
					const r = el.getBoundingClientRect();
					return [r.x, r.width, r.height, el.clientWidth].map((n) => n.toFixed(1)).join();
				})
				.join(' ');
		for (let i = 0; i < 4; i++) await frame();
		const seen = new Set<string>();
		for (let i = 0; i < 4; i++) {
			seen.add(places());
			await frame();
		}
		const bar = leaf.querySelector('.bar')!;
		return {
			moves: seen.size > 1,
			// What a width decides: the parts folded away, the path's, the panel.
			shows: [
				[...bar.querySelectorAll('.toolbar > *')].map((el) =>
					el.classList.contains('folded') ? '-' : '+'
				),
				bar.querySelector('.label')?.classList.contains('folded') ? 'icon' : 'word',
				bar.querySelector('nav')?.children.length,
				leaf.querySelector('.side') ? 'panel' : 'alone'
			].join('')
		};
	});
}

/** Every width where the page never settles, looking closely at each where what shows changes. */
async function sweep(page: Page, from: number, to: number, height = 900) {
	const moving: number[] = [];
	const shown = new Set<string>();
	const look = async (width: number) => {
		const { moves, shows } = await at(page, width, height);
		if (moves) moving.push(width);
		shown.add(shows);
		return shows;
	};
	const step = 16;
	let last = await look(from);
	for (let width = from + step; width <= to; width += step) {
		const now = await look(width);
		if (now !== last) for (let w = width - step + 1; w < width; w++) await look(w);
		last = now;
	}
	return { moving, shown: shown.size };
}

for (const words of [false, true])
	for (const panels of [true, false])
		test(`${words ? 'a long note' : 'an empty note'} settles at every width, the panels ${panels ? 'open' : 'closed'}`, async ({
			browser
		}) => {
			test.setTimeout(90_000);
			const { page, notebook } = await newOwner(browser);
			const above = await makeNote(page, notebook.id, { title: 'The harbor and its lights' });
			await openNote(page, notebook.id, {
				title: 'Keeper of the north light',
				parent_id: above,
				body: words ? Array(30).fill(WORDS.repeat(3)).join('\n\n') : ''
			});
			await expect(page.getByRole('toolbar', { name: 'Format and insert' })).toBeVisible();
			if (!panels) {
				await page.setViewportSize({ width: 1600, height: 900 });
				await page.getByRole('button', { name: 'Hide contents and notes' }).click();
				await page.getByRole('button', { name: 'Hide notes', exact: true }).click();
			}
			const { moving, shown } = await sweep(page, 730, 1750);
			expect(moving, 'widths where the page never settles').toEqual([]);
			// It really was taken through its folds.
			expect(shown).toBeGreaterThan(5);
		});

test('the panel beside a page does not come and go with the scroll bar', async ({ browser }) => {
	test.setTimeout(90_000);
	const { page, notebook } = await newOwner(browser);
	await openNote(page, notebook.id, { body: Array(9).fill(WORDS.repeat(4)).join('\n\n') });
	const measured = () =>
		page.evaluate(() => {
			const leaf = document.querySelector<HTMLElement>('.leaf')!;
			return {
				panel: !!leaf.querySelector('.side'),
				scrollBar: leaf.offsetWidth - leaf.clientWidth,
				tall: leaf.querySelector<HTMLElement>('.doc')!.scrollHeight
			};
		});
	// The first width with room for the panel.
	let width = 900;
	while (!(await at(page, width, 400), await measured()).panel) width += 4;
	const beside = await measured();
	expect(beside.scrollBar, 'the scroll bar takes room').toBeGreaterThan(0);
	await at(page, width - 24, 400);
	const alone = await measured();
	expect(alone.panel).toBe(false);
	expect(beside.tall, 'the page is taller beside the panel').toBeGreaterThan(alone.tall + 20);
	// In windows with room for the page alone, and not beside the panel.
	const { frame } = await page.evaluate(() => ({
		frame: innerHeight - document.querySelector<HTMLElement>('.beside')!.parentElement!.clientHeight
	}));
	const bar = await page.locator('.leaf .bar').evaluate((el) => el.clientHeight + 1);
	const taller = beside.tall - alone.tall;
	const wrong: string[] = [];
	for (const tall of [0.1, 0.5, 0.9].map((part) => alone.tall + part * taller)) {
		const height = Math.round(tall + bar + frame);
		let before = false;
		for (let w = width - 24; w <= width + 20; w += 3) {
			const { moves } = await at(page, w, height);
			const { panel } = await measured();
			// Shown at one width, it is shown at every wider one.
			if (moves || (before && !panel)) wrong.push(`${w}x${height}`);
			before = panel;
		}
		expect(before, 'the panel shows in the end').toBe(true);
	}
	expect(wrong).toEqual([]);
});
