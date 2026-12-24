// Devices that write, go offline and are closed at random, on a server that is restored
// to random earlier points: at the end every word anyone wrote is in its note, or in
// that person's Recovered text, or a person deleted or replaced it. They write in new empty
// lines, with a line break or a picture in some, in the Markdown view while others type, in
// a note of 220 lines that say the same, and beside spaces, emoji and words that are there
// already. A run is told by its seed, which is in the test's name. Others are run with, for
// instance,
//   PRESTON_SEEDS=100-140 make test-e2e E2E=e2e/restoredRandom.e2e.ts E2E_SHARDS=1
import { expect, test, type BrowserContext, type Page } from './test';
import { random } from '../src/lib/random';
import {
	apiCall,
	atHome,
	controlled,
	held,
	makeSubnotebook,
	noteAt,
	noteText,
	noteTitle
} from './helpers';
import { OwnServer } from './ownServer';

const seeds = (process.env.PRESTON_SEEDS ?? '1-3').split(',').flatMap((s) => {
	const [from, to = from] = s.split('-').map(Number);
	return Array.from({ length: to - from + 1 }, (_, i) => from + i);
});
const STEPS = Number(process.env.PRESTON_STEPS ?? 24);

interface Device {
	name: string;
	user: string;
	context: BrowserContext;
	page: Page | null;
	offline: boolean;
}
interface Word {
	word: string;
	user: string;
	note: string;
	kind: 'text' | 'title' | 'comment' | 'quick';
	at: number;
}
/** What is there again and again, typed before a word. */
const AGAIN = ['', '', ' the tide', '  ', ' \u{1f30a}', ' \u{1f332}\u{1f30a}', ' aa'];
const LONG = Array.from(
	{ length: 220 },
	(_, i) => ['The tide was out.', 'Nobody spoke.', 'aa'][i % 3]
);

/** Everything in this browser's Recovered text, read or not, as it is stored. */
const recovered = (page: Page) =>
	page.evaluate(
		() =>
			new Promise<string>((done) => {
				const open = indexedDB.open('preston-recovered');
				open.onsuccess = () => {
					const db = open.result;
					if (!db.objectStoreNames.contains('texts')) return (db.close(), done(''));
					db.transaction('texts').objectStore('texts').getAll().onsuccess = (e) => {
						db.close();
						done(JSON.stringify((e.target as IDBRequest<unknown>).result));
					};
				};
			})
	);

for (const seed of seeds)
	test(`no word is lost, whatever happens and in what order (seed ${seed})`, async ({
		browser
	}) => {
		test.setTimeout(300_000);
		const r = random(seed);
		const some = (n: number) => Math.floor(r() * n);
		const one = <T>(of: T[]) => of[some(of.length)];
		const letters = (n: number) =>
			Array.from({ length: n }, () => 'bcdfghjklmnpqrstvwxz'[some(20)]).join('');
		const log: string[] = [];

		const server = await OwnServer.start(`random-${test.info().project.name}-${seed}`);
		try {
			const ada = await server.setUp(browser);
			const made = await apiCall(ada.page, 'POST', '/notebooks', { name: 'Harbor Press' });
			const ws = made.body.id as string;
			const ben = await server.join(
				browser,
				await server.invite(ada.page, ws, 'ben@example.com'),
				'Ben'
			);
			const second = await server.secondDevice(browser);
			const devices: Device[] = [
				{ name: 'ada-1', user: 'ada', ...ada, offline: false },
				{ name: 'ada-2', user: 'ada', ...second, offline: false },
				{ name: 'ben', user: 'ben', ...ben, offline: false }
			];
			const { notes } = await makeSubnotebook(
				ada.page,
				ws,
				{ name: 'For all' },
				['One', 'Two', 'Three'].map((title) => ({
					title,
					body: title === 'Three' ? ['Begun.', ...LONG].join('\n\n') : 'Begun.'
				}))
			);
			const { id: attic } = await makeSubnotebook(ada.page, ws, { name: 'Attic' });
			const hide = `/notebooks/${ws}/subnotebooks/${attic}/private`;
			expect((await apiCall(ada.page, 'PUT', hide, { private: true })).status).toBe(204);
			const forAll = (await apiCall(ada.page, 'GET', `/notebooks/${ws}/notes/${notes[0]}`)).body
				.subnotebook_id as string;
			for (const d of devices) {
				d.context.setDefaultTimeout(10_000);
				await d.page!.goto(noteAt(ws, notes[0]!));
				await expect(noteText(d.page!)).toContainText('Begun.');
				await controlled(d.page!);
			}

			const words: Word[] = [];
			const deleted = new Map<string, number>();
			/** When a note was last put where Ben can't see it, and so left their devices. */
			const hidden = new Map<string, number>();
			const backups = [server.backup()];
			let up = true;
			let restores = 0;
			let doing = '';
			let acting: Device | undefined;

			const pageOf = async (d: Device) => {
				if (!d.page) {
					d.page = await d.context.newPage();
					await d.page.goto(noteAt(ws, one(notes as string[])));
				}
				return d.page;
			};
			/** Opens a note there to write in. False when it is gone from that device, or in the trash. */
			const at = async (d: Device, note: string) => {
				const page = await pageOf(d);
				if (new URL(page.url()).searchParams.get('note') !== note)
					await page.goto(noteAt(ws, note));
				return noteText(page)
					.and(page.locator('[contenteditable="true"]'))
					.waitFor({ timeout: 4000 })
					.then(
						() => true,
						() => false
					);
			};
			const write = async (page: Page, word: string) => {
				if (some(2)) await page.keyboard.type(word);
				else await page.keyboard.insertText(word);
			};
			const newWord = (d: Device, note: string, kind: Word['kind'], at: number) => {
				const word = `q${letters(9)}`;
				words.push({ word, user: d.user, note, kind, at });
				return word;
			};

			/** Puts a picture that is there already in the line, as copied from a note. */
			const pastePicture = (page: Page) =>
				noteText(page).evaluate((el) => {
					const data = new DataTransfer();
					data.setData('text/html', '<img src="/favicon.svg" alt="A boat">');
					el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
				});
			/** Turns a note's Markdown view on or off, from the bar or, on a phone, the note's menu. */
			const turn = async (page: Page) => {
				const button = page.getByRole('button', { name: 'Markdown', exact: true });
				if (await button.isVisible()) return button.click();
				const done = page.locator('.leaf').getByRole('button', { name: 'Done', exact: true });
				if (await done.isVisible()) await done.click();
				await page.getByRole('button', { name: 'More for this note' }).click();
				await page.getByRole('menuitem', { name: /^(Edit as Markdown|Show formatted)$/ }).click();
			};
			/** Writes in the Markdown view while someone else, if they have the note too, types in it. */
			const inMarkdown = async (d: Device, note: string, n: number, step: number) => {
				const page = d.page!;
				await turn(page);
				const view = page.getByLabel('Note as Markdown');
				await view.focus();
				await page.keyboard.press('Control+End');
				await page.keyboard.type(`${one(['\n\n', ' ', '\n\n- ', '\n\n  \n'])}`);
				const word = newWord(d, note, 'text', step);
				await page.keyboard.type(word.slice(0, 5));
				const other = one(devices.filter((x) => x !== d));
				let and = '';
				if (other.page && (await at(other, note))) {
					await noteText(other.page).click();
					await other.page.keyboard.press(one(['Control+End', 'Control+Home', 'End']));
					const theirs = newWord(other, note, 'text', step);
					await write(other.page, theirs);
					and = ` while ${other.name} types ${theirs}`;
				}
				await page.keyboard.type(word.slice(5));
				await view.blur();
				await turn(page);
				await expect(noteText(page)).toBeVisible();
				return `${d.name} writes ${word} in ${n} as Markdown${and}`;
			};

			const doOne = async (step: number): Promise<string> => {
				const d = one(devices);
				const note = one(notes as string[]);
				const n = notes.indexOf(note);
				const what = some(100);
				acting = d;
				doing = `${what} by ${d.name} on ${n}`;
				if (what < 38) {
					if (!(await at(d, note))) return `${d.name} has no note ${n}`;
					await noteText(d.page!).click();
					await d.page!.keyboard.press('Control+End');
					const how = one(['', '', 'line', 'break', 'picture', 'Markdown'] as const);
					if (how === 'Markdown') return inMarkdown(d, note, n, step);
					if (how) await d.page!.keyboard.press('Enter');
					if (how === 'break') await d.page!.keyboard.press('Shift+Enter');
					if (how === 'picture') await pastePicture(d.page!);
					await d.page!.keyboard.insertText(one(AGAIN));
					await d.page!.keyboard.type(' ');
					const word = newWord(d, note, 'text', step);
					await write(d.page!, word);
					return `${d.name} types ${word} in ${n}${how && `, after a ${how}`}`;
				}
				if (what < 46) {
					if (!(await at(d, note))) return `${d.name} has no note ${n}`;
					await noteTitle(d.page!).click();
					const word = newWord(d, note, 'title', step);
					await noteTitle(d.page!).fill(word);
					await d.page!.keyboard.press('Tab');
					return `${d.name} calls ${n} ${word}`;
				}
				if (what < 53) {
					if (!(await at(d, note))) return `${d.name} has no note ${n}`;
					const page = d.page!;
					// A phone has no room for the button while the note is written in.
					const done = page.locator('.leaf').getByRole('button', { name: 'Done', exact: true });
					if (await done.isVisible()) await done.click();
					const button = page.getByRole('button', { name: /^Comments on this note/ });
					if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
					await page.getByRole('button', { name: 'Comment on the note' }).first().click();
					await expect(page.getByLabel('Your comment on the note')).toBeFocused();
					const word = newWord(d, note, 'comment', step);
					await write(page, word);
					await page.getByRole('button', { name: 'Comment', exact: true }).click();
					// On a phone they are in a sheet over the note.
					const close = page.getByRole('dialog', { name: 'Comments' });
					if (await close.isVisible())
						await close.getByRole('button', { name: 'Close', exact: true }).click();
					return `${d.name} says ${word} on ${n}`;
				}
				if (what < 58) {
					const page = await pageOf(d);
					const quick = page.getByRole('dialog', { name: 'Quick note' });
					await page.goto('/unfiled');
					await expect(page.getByRole('heading', { level: 1 })).toBeAttached();
					const tab = page.locator('nav.tabs').getByRole('button', { name: 'Quick note' });
					if (await tab.isVisible()) await tab.click();
					else await page.keyboard.press('n');
					await expect(quick).toBeVisible();
					const word = newWord(d, '', 'quick', step);
					await write(page, word);
					if (some(2)) await quick.getByRole('button', { name: 'Done' }).click();
					return `${d.name} notes ${word}`;
				}
				if (what < 67) {
					d.offline = !d.offline;
					await d.context.setOffline(d.offline);
					return `${d.name} goes ${d.offline ? 'offline' : 'online'}`;
				}
				if (what < 73) {
					await d.page?.close();
					d.page = null;
					return `${d.name} closes`;
				}
				if (what < 77 && up) {
					const to = { subnotebook_id: some(2) ? attic : forAll, parent_id: null };
					const { request } = devices[0].context;
					const moved = await request
						.patch(`${server.url}/api/v1/notebooks/${ws}/notes/${note}`, {
							data: to,
							headers: { Origin: server.url }
						})
						.then((res) => res.status());
					if (moved === 200 && to.subnotebook_id === attic) hidden.set(note, step);
					return `ada moves ${n} to ${to.subnotebook_id === attic ? 'the attic' : 'all'}: ${moved}`;
				}
				if (what < 78 && up) {
					const { request } = devices[0].context;
					const gone = await request
						.delete(`${server.url}/api/v1/notebooks/${ws}/notes/${note}`, {
							headers: { Origin: server.url }
						})
						.then((res) => res.status());
					deleted.set(note, step);
					return `ada deletes ${n}: ${gone}`;
				}
				if (what < 82) {
					if (up) await server.stop();
					else await server.start();
					up = !up;
					return up ? 'the server starts' : 'the server stops';
				}
				if (what < 90 && up) {
					backups.push(server.backup());
					return `backup ${backups.length - 1}`;
				}
				if (restores < 4) return restore();
				return 'nothing';
			};
			const restore = async () => {
				const which = some(backups.length);
				await server.restore(backups[which]);
				up = true;
				restores++;
				return `restored to backup ${which}`;
			};

			try {
				for (let step = 0; step < STEPS; step++) {
					try {
						log.push(`${step}: ${await doOne(step)}`);
					} catch (err) {
						// A page can hear that a note is gone just as someone turns to it.
						const gone = /^(This note is (in the trash|somewhere else now)|Note not found)$/;
						if (!(await acting?.page?.getByRole('heading', { name: gone }).isVisible()))
							throw new Error(`Step ${step}: ${doing}`, { cause: err });
						log.push(`${step}: ${doing}, and the note is gone`);
					}
					if (some(3)) await new Promise((ok) => setTimeout(ok, some(1500)));
				}
				if (!restores) log.push(await restore());
				if (!up) await server.start();

				// Everyone is back, and settles.
				let there = '';
				const kept: Record<string, string> = { ada: '', ben: '' };
				for (const d of devices) {
					await d.context.setOffline(false);
					const page = (d.page ??= await d.context.newPage());
					await page.goto('/');
					await atHome(page);
				}
				for (let round = 0; round < 2; round++)
					for (const { page } of devices) {
						await page!.reload();
						await atHome(page!);
						await expect(page!.locator('.sync.synced').first()).toBeAttached({ timeout: 40_000 });
						await expect.poll(async () => (await held(page!)).outbox, { timeout: 40_000 }).toBe(0);
						await page!.waitForTimeout(400);
					}
				for (const d of devices) {
					await d.page!.goto('/recovered');
					await d.page!.waitForTimeout(400);
					kept[d.user] += await recovered(d.page!);
					const own = (await apiCall(d.page!, 'GET', '/notebooks')).body;
					for (const { id } of own.items ?? own)
						there += JSON.stringify(
							(await apiCall(d.page!, 'GET', `/notebooks/${id}/sync/bootstrap?schema=1`)).body
						);
				}

				for (const id of notes) {
					const { body } = await apiCall(devices[0].page!, 'GET', `/notebooks/${ws}/notes/${id}`);
					// Half an emoji is none.
					expect(body?.body ?? '').not.toContain('\ufffd');
				}
				const has = (all: string, w: Word) => {
					if (all.includes(w.word)) return true;
					// The server's text can take the place of what is typed in the middle of a word.
					for (let i = 1; i < w.word.length; i++)
						if (all.includes(w.word.slice(0, i)) && all.includes(w.word.slice(i))) {
							if (Math.max(i, w.word.length - i) >= 6) return true;
						}
					return false;
				};
				const isGone = (w: Word) =>
					(deleted.get(w.note) ?? -1) >= w.at ||
					(w.user === 'ben' && (hidden.get(w.note) ?? -1) >= w.at) ||
					(w.kind === 'title' &&
						words.some((o) => o.kind === 'title' && o.note === w.note && o.at > w.at));
				const lost = words.filter((w) => !isGone(w) && !has(there + kept[w.user], w));
				const inText = words.filter((w) => kept[w.user].includes(w.word)).length;
				console.log(
					`seed ${seed}: ${words.length} words, ${restores} restores, ${inText} in Recovered text, ${words.filter(isGone).length} deleted or out of sight, ${lost.length} lost; ${log.filter((l) => l.includes('after a')).length} in a new line, ${log.filter((l) => l.includes('as Markdown')).length} as Markdown, ${log.filter((l) => l.includes(' while ')).length} of them while someone typed`
				);
				expect(lost).toEqual([]);
			} catch (err) {
				console.log(`seed ${seed}:\n${log.join('\n')}`);
				for (const d of devices)
					await d.page
						?.screenshot({ path: test.info().outputPath(`${d.name}.png`) })
						.catch(() => {});
				throw err;
			}
		} finally {
			await server.end();
			await Promise.all(browser.contexts().map((c) => c.close()));
		}
	});
