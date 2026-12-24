// People who write without a pause, on devices in every kind of trouble at once: tabs that
// die in the middle of a word, no room on the disk, two windows, clocks that are wrong and
// no connection. At the end every word but those of the last moment before a tab died is on
// the server, once, in the order it was written, and nobody was told of a loss. A run is
// told by its seed, which is in the test's name. Others are run with, for instance,
//   PRESTON_SEEDS=100-140 make test-e2e E2E=e2e/troubleRandom.e2e.ts E2E_SHARDS=1
import { expect, test, type BrowserContext, type Page } from './test';
import { random } from '../src/lib/random';
import {
	atHome,
	held,
	makeNote,
	makeSubnotebook,
	newMember,
	newOwner,
	noteAt,
	noteText,
	serverNote,
	serverSignIn,
	SIGNED_OUT
} from './helpers';

const seeds = (process.env.PRESTON_SEEDS ?? '1-3').split(',').flatMap((s) => {
	const [from, to = from] = s.split('-').map(Number);
	return Array.from({ length: to - from + 1 }, (_, i) => from + i);
});
const STEPS = Number(process.env.PRESTON_STEPS ?? 24);
/** What a tab that dies may take along: half a second's typing, and keys on their way. */
const LAST = 900;

/** Writes that fail: none, those to IndexedDB, or all. */
type Room = 'some' | 'little' | 'none';
interface Device {
	name: string;
	context: BrowserContext;
	/** Its windows; one that is closed or has died is null. */
	pages: (Page | null)[];
	room: Map<Page, Room>;
	offline: boolean;
	/** The window that died last, until it is opened again. */
	died?: number;
}
interface Word {
	word: string;
	/** Words of one phrase keep their order. */
	phrase: number;
	note: string;
	kind: 'text' | 'name';
	device: Device;
	/** When its last letter was typed. */
	done: number;
	isLast?: boolean;
}
type Troubled = { room: Room; clockIsOff: (ms: number) => void };

/** Puts the troubles in a page: a clock that is off, and writes that can be made to fail. */
function troubled() {
	const page = globalThis as unknown as Troubled;
	const Real = Date;
	const set = Storage.prototype.setItem;
	const off = 'test.clock-is-off';
	const now = () => Real.now() + Number(localStorage.getItem(off) ?? 0);
	page.clockIsOff = (ms) => set.call(localStorage, off, String(ms));
	globalThis.Date = class extends Real {
		constructor(...given: unknown[]) {
			super(...((given.length ? given : [now()]) as [number]));
		}
		static now = now;
	} as DateConstructor;
	page.room = 'some';
	const fail = () => {
		throw new DOMException('No room', 'QuotaExceededError');
	};
	const { add, put } = IDBObjectStore.prototype;
	IDBObjectStore.prototype.add = function (...a) {
		return page.room === 'some' ? add.apply(this, a) : fail();
	};
	IDBObjectStore.prototype.put = function (...a) {
		return page.room === 'some' ? put.apply(this, a) : fail();
	};
	Storage.prototype.setItem = function (...a) {
		return page.room === 'none' ? fail() : set.apply(this, a);
	};
}

/**
 * Whether a word is there in two parts. The start of it can reach the others before the
 * rest does, which waits for a connection: what they write meanwhile comes in between.
 */
function inTwo(text: string, word: string): boolean {
	for (let i = 1; i < word.length; i++) {
		const [start, rest] = [word.slice(0, i), word.slice(i)];
		if (Math.max(start.length, rest.length) < 4) continue;
		const at = text.search(new RegExp(`(^|\\W)${start}`));
		if (at >= 0 && text.indexOf(rest, at + i) >= 0) return true;
	}
	return false;
}

for (const seed of seeds)
	test(`every word is saved, whatever trouble the device is in (seed ${seed})`, async ({
		browser,
		browserName,
		isMobile
	}) => {
		test.skip(isMobile || browserName !== 'chromium', 'only there can a tab be made to die');
		test.setTimeout(180_000);
		const r = random(seed);
		const some = (n: number) => Math.floor(r() * n);
		const one = <T>(of: T[]) => of[some(of.length)];
		const newWord = () =>
			`q${Array.from({ length: 5 + some(4) }, () => 'bcdfghjklmnpqrstvwxz'[some(20)]).join('')}`;
		const log: string[] = [];

		const ada = await newOwner(browser, 'Ada');
		const ben = await newMember(ada.page, () => browser.newContext(SIGNED_OUT), 'Ben');
		const ws = ben.notebook.id;
		const second = await browser.newContext(SIGNED_OUT);
		await serverSignIn(second, ada.email);
		const shed = (await makeSubnotebook(ada.page, ws, { name: 'Shed' })).id;
		const notes: string[] = [];
		for (const title of ['One', 'Two'])
			notes.push(
				await makeNote(ada.page, ws, {
					...{ title, body: 'Begun.', aliases: ['Begun'], subnotebook_id: shed }
				})
			);

		const devices: Device[] = [];
		for (const [name, context] of [
			['ada-1', ada.page.context()],
			['ada-2', second],
			['ben', ben.context]
		] as const) {
			await context.addInitScript(troubled);
			for (const page of context.pages()) await page.close();
			devices.push({ name, context, pages: [null, null], room: new Map(), offline: false });
		}
		const words: Word[] = [];
		let phrases = 0;

		/** A window of a device with a note open. */
		const at = async (d: Device, w: number, note: string) => {
			let page = d.pages[w];
			if (!page) {
				page = d.pages[w] = await d.context.newPage();
				d.room.set(page, 'some');
				if (d.died === w) d.died = undefined;
				// A tab can take along another that is in the same process.
				page.on('crash', () => {
					d.pages[w] = null;
					d.died = w;
				});
			}
			if (new URL(page.url(), 'http://x').searchParams.get('note') !== note) {
				// With no room at all what is in the page would go with it: people are told so.
				if (d.room.get(page) === 'none') await makeRoom(d, page, 'some');
				await page.goto(noteAt(ws, note));
			}
			await expect(noteText(page)).toContainText('Begun.', { timeout: 15_000 });
			return page;
		};
		const makeRoom = async (d: Device, page: Page, room: Room) => {
			await page.evaluate((to) => ((globalThis as unknown as Troubled).room = to), room);
			d.room.set(page, room);
			// What waited is written now.
			if (room === 'some')
				await expect.poll(() => page.locator('.sync.unsaved').count(), { timeout: 40_000 }).toBe(0);
		};
		const connect = async (d: Device, isOn: boolean) => {
			// The browser does not answer this for a while where a tab has died, even if another
			// is open, until there is a new one.
			if (d.died !== undefined || !d.pages.some((p) => p)) await at(d, d.died ?? 0, notes[0]);
			await d.context.setOffline(!isOn);
			d.offline = !isOn;
		};
		/** Types some words without a pause. */
		const type = async (d: Device, page: Page, note: string, kind: Word['kind']) => {
			const phrase = ++phrases;
			const all = Array.from({ length: kind === 'name' ? 2 : 3 + some(6) }, newWord);
			for (const [i, word] of all.entries()) {
				await page.keyboard.type(i || kind === 'text' ? ` ${word}` : word, { delay: 25 });
				words.push({ word, phrase, note, kind, device: d, done: Date.now() });
			}
			return all.join(' ');
		};
		const dies = async (d: Device, page: Page) => {
			const crashed = page.waitForEvent('crash');
			const cdp = await d.context.newCDPSession(page);
			const when = Date.now();
			void cdp.send('Page.crash').catch(() => {});
			await crashed;
			// Nothing can be asked of a browser that has a dead tab in it.
			for (const p of d.context.pages()) if (!d.pages.includes(p)) await p.close();
			for (const w of words) if (w.device === d && w.done > when - LAST) w.isLast = true;
		};

		const doOne = async (): Promise<string> => {
			const d = one(devices);
			const w = d.name === 'ada-1' ? some(2) : 0;
			const note = one(notes);
			const n = notes.indexOf(note) + 1;
			const what = some(100);
			const who = `${d.name}${w ? ' (window 2)' : ''}`;
			if (what < 58) {
				const page = await at(d, w, note);
				const isName = what < 12;
				if (isName) await page.getByLabel('Another name').click();
				else {
					await noteText(page).click();
					await page.keyboard.press('Control+End');
				}
				const said = await type(d, page, note, isName ? 'name' : 'text');
				// The tab dies with the last key; but not where it is known that nothing is kept.
				const isDying = d.pages.every((p) => !p || d.room.get(p) !== 'none') && some(4) === 0;
				if (isDying) await dies(d, page);
				else if (isName) await page.keyboard.press('Enter');
				return `${who} writes ${isName ? 'a name ' : ''}in ${n}: ${said}${isDying ? ', and dies' : ''}`;
			}
			if (what < 72) {
				await connect(d, d.offline);
				return `${d.name} goes ${d.offline ? 'offline' : 'online'}`;
			}
			const page = await at(d, w, note);
			if (what < 86) {
				const room = one<Room>(
					['some', 'little', 'none'].filter((x) => x !== d.room.get(page)) as Room[]
				);
				await makeRoom(d, page, room);
				return `${who} has ${room} room`;
			}
			const minutes = one([0, 3, 50, -50, 600, -600]);
			await page.evaluate(
				(ms) => (globalThis as unknown as Troubled).clockIsOff(ms),
				minutes * 60_000
			);
			return `the clock of ${d.name} is ${minutes} minutes off`;
		};

		try {
			// Each is opened with a connection first, or there is nothing to write in.
			for (const d of devices) for (const note of notes) await at(d, 0, note);
			for (let step = 0; step < STEPS; step++) {
				log.push(`${step}: ${await doOne()}`);
				if (some(3)) await new Promise((ok) => setTimeout(ok, some(900)));
			}

			for (const d of devices) {
				await connect(d, true);
				for (const page of d.pages)
					if (page) {
						log.push(`${d.name} has room again`);
						await makeRoom(d, page, 'some');
					}
			}
			for (const d of devices) {
				const page = d.pages.find((p) => p) ?? (await d.context.newPage());
				await page.goto('/');
				await atHome(page);
				await expect(page.locator('.sync.synced').first()).toBeAttached({ timeout: 40_000 });
				await expect.poll(async () => (await held(page)).outbox, { timeout: 40_000 }).toBe(0);
				await page.goto('/recovered');
				await expect(page.getByRole('heading', { name: 'No recovered text' })).toBeVisible();
			}
			const bad: string[] = [];
			const reader = devices[0].pages.find((p) => p) ?? devices[0].context.pages()[0];
			for (const note of notes) {
				const { body, aliases } = await serverNote(reader, ws, note);
				const texts = { text: body as string, name: (aliases as string[]).join('\n') };
				const ends = new Map<number, number>();
				for (const w of words.filter((x) => x.note === note)) {
					const found =
						texts[w.kind].split(w.word).length - 1 || (inTwo(texts[w.kind], w.word) ? 1 : 0);
					const where = `${w.word} (${w.kind} by ${w.device.name})`;
					if (!found && !w.isLast) bad.push(`lost: ${where}`);
					if (found > 1) bad.push(`${found} times: ${where}`);
					if (!found) continue;
					const from = texts[w.kind].indexOf(w.word);
					if (from < 0) continue;
					if (from < (ends.get(w.phrase) ?? 0)) bad.push(`out of order: ${where}`);
					ends.set(w.phrase, from);
				}
			}
			if (bad.length)
				for (const note of notes) log.push(JSON.stringify(await serverNote(reader, ws, note)));
			expect(bad).toEqual([]);
			console.log(
				`seed ${seed}: ${words.length} words, ${words.filter((w) => w.isLast).length} of a last moment`
			);
		} catch (err) {
			console.log(`seed ${seed}:\n${log.join('\n')}`);
			throw err;
		} finally {
			for (const { context } of devices) await context.close();
		}
	});
