// Ways out of this device with something typed a moment ago, which no timer has
// saved yet: IndexedDB and the server are stand-ins.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Op } from './sync/replica.svelte';
import { testStorage } from './sync/testStorage';

let pushed: Op[] = [];
let offline = false;
let slow = 0;
let epoch = 'e';

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('./api/client', async (actual) => {
	const real = await actual<typeof import('./api/client')>();
	const reach = async () => {
		if (slow) await new Promise((r) => setTimeout(r, slow));
		if (offline) throw new real.ApiError('network', 'No network.', 0);
	};
	return {
		...real,
		call: (p: Promise<unknown>) => p,
		api: {
			GET: async (path: string) => {
				// It is back, though what was written has not gone yet.
				if (path === '/auth/state') return { epoch };
				await reach();
				if (path.endsWith('/bootstrap')) return { seq: 0, epoch, rows: [] };
				return { seq: 0, more: false, changes: [] };
			},
			POST: async (_: string, { body }: { body?: { ops: Op[] } }) => {
				await reach();
				pushed.push(...(body?.ops ?? []));
				return { results: body?.ops.map((op) => ({ opId: op.opId, status: 'applied' })) };
			}
		}
	};
});

const { engine } = await import('./sync/engine.svelte');
const { local, wipeLocal } = await import('./sync/db');
const { openText } = await import('./sync/openTexts');
const { sendTyping } = await import('./sync/sendTyping');
const { session } = await import('./session.svelte');
const { heldFor, hold } = await import('./sync/held');
const journal = await import('./sync/journal');
const { draftsOf, dropDrafts, keepDraft } = await import('./sync/commentDrafts');
const { deviceOwner, setOwner } = await import('./owner');
const { claimDevice, forgetEnded, releaseHeld, sayLeft } = await import('./arriving');
const { notSentBeforeDeleting, sessionEnded, signOutHere, warnOfUnsent } =
	await import('./signout');
const { rememberNext } = await import('./next');
const { recoveredDB, recoveredFor, textOf } = await import('./recovered/store');
const { leftOnPage } = await import('./recovered/leftOnPage.svelte');
const { toasts } = await import('./toasts.svelte');

const ws = 'w1';
/** A field with letters typed and not saved, as an editor has them. */
function typing(title: string, leaving = false) {
	let waiting = true;
	return openText({
		leaving,
		save: () => {
			if (waiting) void engine.mutate(ws, 'note', 'p1', { title });
			waiting = false;
		}
	});
}
const titles = (edits: { op: Op }[]) => edits.map((e) => e.op.fields.title);
const said = () => toasts.items.map((t) => t.message);
let close = () => {};

beforeEach(async () => {
	const kept = new Map<string, string>();
	vi.stubGlobal('localStorage', testStorage(kept));
	vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} });
	vi.stubGlobal('location', { protocol: 'http:', host: 'localhost' });
	vi.stubGlobal(
		'WebSocket',
		class {
			static OPEN = 1;
			readyState = 0;
			close() {}
		}
	);
	await wipeLocal();
	await recoveredDB.texts.clear();
	session.user = null;
	for (const t of [...toasts.items]) toasts.dismiss(t.id);
	pushed = [];
	offline = false;
	slow = 0;
	epoch = 'e';
	engine.user = 'ada';
	await engine.start([ws]);
	// It looks for something to send as it starts: what is written next is not in that.
	await engine.flush();
});
afterEach(() => {
	close();
	engine.stop();
	vi.unstubAllGlobals();
});

describe('signing out right after typing', () => {
	it('sends the last words, and says nothing', async () => {
		close = typing('The harbor');
		expect(await warnOfUnsent(() => {})).toBe(false);
		expect(pushed.map((op) => op.fields.title)).toEqual(['The harbor']);
		expect(said()).toEqual([]);
	});

	it('warns when they could not be sent, a field still being written in too', async () => {
		offline = true;
		close = typing('The harbor', true);
		expect(await warnOfUnsent(() => {})).toBe(true);
		expect(said()).toEqual(['1 change not sent yet. Signing out here deletes it.']);
	});

	it('warns when the server wants a newer app and takes nothing', async () => {
		engine.updateRequired = true;
		close = typing('The harbor');
		expect(await warnOfUnsent(() => {}, { say: notSentBeforeDeleting })).toBe(true);
		expect(said()[0]).toMatch(/^1 change not sent yet\. Deleting your account loses it/);
		engine.updateRequired = false;
	});
});

it('a session that ends keeps the last words for the next sign-in', async () => {
	offline = true;
	session.user = { id: 'ada' } as typeof session.user;
	close = typing('The harbor');
	await sessionEnded();
	expect(heldFor('ada').map((e) => e.op.fields.title)).toEqual(['The harbor']);
});

it('a notebook this person is taken out of leaves the last words in Recovered text', async () => {
	offline = true;
	close = typing('The harbor');
	await engine.setNotebooks([]);
	const kept = await recoveredFor('ada');
	expect(kept.map(textOf)).toEqual(['The harbor']);
});

it('a history waits only so long for what was typed to go', async () => {
	slow = 300;
	close = typing('The harbor');
	const from = performance.now();
	await sendTyping(30);
	expect(performance.now() - from).toBeLessThan(200);
	expect(pushed).toEqual([]);
	await vi.waitFor(() => expect(pushed).toHaveLength(1));
});

describe('the way out', () => {
	const me = { id: 'ada' } as NonNullable<typeof session.user>;
	const comment = { user: 'ada', ws, note: 'p1', on: 'note' };
	beforeEach(() => {
		session.user = me;
		setOwner('ada');
	});

	it('shows on the page what there is no room for, and holds the page until it is read', async () => {
		offline = true;
		const no = () => {
			throw new DOMException('No room', 'QuotaExceededError');
		};
		vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(no);
		vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(no);
		const { getItem } = localStorage;
		vi.stubGlobal('localStorage', { getItem, removeItem: () => {}, setItem: no });
		void engine.mutate(ws, 'note', 'p1', { title: 'The harbor' });
		keepDraft(comment, 'Ask about the boat.');
		await sessionEnded();
		vi.restoreAllMocks();
		expect(leftOnPage.items.map(textOf)).toEqual(['The harbor', 'Ask about the boat.']);
		expect(said().at(-1)).toMatch(/could not be kept\. What you wrote is on this page\./);
		let gone = false;
		const seen = leftOnPage.seen().then(() => (gone = true));
		await new Promise((r) => setTimeout(r, 20));
		expect(gone).toBe(false);
		leftOnPage.done();
		await seen;
		dropDrafts(() => true);
	});

	it('warns of what only another window has, and does not show there what was agreed to go', async () => {
		const other = new BroadcastChannel('preston.windows');
		const told: string[] = [];
		other.onmessage = ({ data }) => {
			if (data.agreed) return told.push(...data.agreed);
			if (!data.ask || data.user !== 'ada') return;
			const what = { changes: ['only-there'], comments: [] };
			other.postMessage({ here: data.ask, from: 'b' });
			setTimeout(() => other.postMessage({ has: data.ask, from: 'b', what }), 300);
		};
		let agreed: ReadonlySet<string> | 'all' = new Set();
		expect(await warnOfUnsent((ids) => (agreed = ids))).toBe(true);
		expect(said()).toEqual(['1 change not sent yet. Signing out here deletes it.']);
		toasts.items[0].action?.run();
		expect([...agreed]).toEqual(['only-there']);
		expect(await warnOfUnsent(() => {}, { agreed })).toBe(false);
		await signOutHere(agreed, async () => {});
		await vi.waitFor(() => expect(told).toEqual(['only-there']));
		other.close();
	});

	it('keeps what is typed while the session ends', async () => {
		await signOutHere(new Set(), async () => {
			close = typing('Typed late', true);
		});
		expect(titles(heldFor('ada'))).toEqual(['Typed late']);
		expect(said()).toEqual(['You were signed out. Sign in again to send 1 change not sent yet.']);
		expect(await local.outbox.count()).toBe(0);
		expect(deviceOwner()).toBeNull();
	});

	it('deletes what the person agreed to, and nothing else', async () => {
		offline = true;
		await engine.mutate(ws, 'note', 'p1', { title: 'Let go' });
		keepDraft(comment, 'Let go too');
		let agreed: Parameters<typeof signOutHere>[0];
		expect(await warnOfUnsent((ids) => (agreed = ids))).toBe(true);
		expect(said()).toEqual([
			'1 change not sent yet and 1 comment not posted yet. Signing out here deletes them.'
		]);
		toasts.items[0].action!.run();
		// Asked with that, it asks no more; with more written, it does.
		expect(await warnOfUnsent(() => {}, { agreed })).toBe(false);
		keepDraft({ ...comment, on: 'words', anchor: 'a' }, 'Another');
		expect(await warnOfUnsent(() => {}, { agreed })).toBe(true);
		await signOutHere(agreed, async () => {
			close = typing('Typed late');
		});
		expect(titles(heldFor('ada'))).toEqual(['Typed late']);
		expect(draftsOf('ada').map((d) => d.text)).toEqual(['Another']);
	});

	it('puts a comment on what has gone since in Recovered text', async () => {
		await engine.mutate(ws, 'note', 'p1', { title: 'The harbor' });
		keepDraft({ ...comment, on: 'reply:t1' }, 'To nobody');
		expect(await warnOfUnsent(() => {})).toBe(false);
		expect((await recoveredFor('ada')).map(textOf)).toEqual(['To nobody']);
		expect(draftsOf('ada')).toEqual([]);
	});

	it('forgets everything when the account goes', async () => {
		offline = true;
		await engine.mutate(ws, 'note', 'p1', { title: 'Gone' });
		keepDraft(comment, 'Gone too');
		await signOutHere('all', async () => {});
		expect(heldFor('ada')).toEqual([]);
		expect(draftsOf('ada')).toEqual([]);
	});

	it('leaves what another tab held a moment ago', async () => {
		hold('ada', [
			{ ws, op: { opId: 'x', entity: 'note', id: 'p2', hlc: '1', fields: { title: 'Theirs' } } }
		]);
		await signOutHere(new Set(), async () => {});
		expect(titles(heldFor('ada'))).toEqual(['Theirs']);
	});

	it('ends nothing when someone is signed in here again', async () => {
		offline = true;
		await engine.mutate(ws, 'note', 'p1', { title: 'Mine' });
		await engine.unsent();
		expect(await sessionEnded(true)).toBe(false);
		// The next start sends it.
		expect(titles(await local.outbox.toArray())).toEqual(['Mine']);
		expect(engine.running).toBe(false);
	});

	it("puts this tab's last words in Recovered text when the device is another's by now", async () => {
		offline = true;
		setOwner('ned');
		await engine.mutate(ws, 'subnotebook', 's1', { name: 'House' });
		close = typing('The harbor');
		expect(await sessionEnded()).toBe(false);
		expect((await recoveredFor('ada')).map(textOf).sort()).toEqual(['House', 'The harbor']);
		expect(await local.outbox.count()).toBe(0);
		expect(deviceOwner()).toBe('ned');
	});

	it.each(['a copy', 'edits that waited', 'the journal'])(
		'gives what was left here in %s to whoever wrote it when someone else signs in',
		async (where) => {
			offline = true;
			const op: Op = { opId: 'x', entity: 'note', id: 'p1', hlc: '1', fields: { title: 'Left' } };
			engine.stop();
			keepDraft(comment, 'Half a comment');
			if (where === 'a copy') await local.outbox.add({ ws, op });
			else {
				// As signing out leaves it.
				await wipeLocal();
				setOwner(null);
				if (where === 'the journal')
					journal.keep({ key: 'x', ws, ops: [op], rows: [], schema: 1, user: 'ada' });
				else hold('ada', [{ ws, op }]);
			}
			expect(await claimDevice('ned')).toBe(where === 'a copy');
			expect((await recoveredFor('ada')).map(textOf).sort()).toEqual(['Half a comment', 'Left']);
			expect(await recoveredFor('ned')).toEqual([]);
			expect(heldFor('ada')).toEqual([]);
			expect(draftsOf('ada')).toEqual([]);
			expect(journal.unfinished()).toEqual([]);
			expect(await local.outbox.count()).toBe(0);
		}
	);

	it("never sends another's edit, nor loses it when it can't be put away", async () => {
		const op: Op = { opId: 'x', entity: 'note', id: 'p1', hlc: '1', fields: { title: 'Left' } };
		await local.outbox.add({ ws, op, user: 'ned' });
		const full = vi.spyOn(recoveredDB.texts, 'bulkAdd').mockRejectedValue(new Error('full'));
		const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
		await engine.flush();
		await signOutHere(new Set(), async () => {});
		expect(pushed).toEqual([]);
		expect(titles(await local.outbox.toArray())).toEqual(['Left']);
		full.mockRestore();
		warned.mockRestore();
	});
});

describe('two people, one after the other, in one browser', () => {
	const left: Op = { opId: 'x', entity: 'note', id: 'p1', hlc: '1', fields: { title: 'Left' } };
	const row = { ws, entity: 'note' as const, id: 'p1', values: { title: 'Mine' }, clocks: {} };

	it('gives nobody a copy that the page closed on as it was being deleted', async () => {
		await engine.unsent();
		engine.stop();
		await local.rows.put(row);
		await local.outbox.add({ ws, op: left, user: 'ada' });
		setOwner(null);
		expect(await claimDevice('ned')).toBe(true);
		expect(await local.rows.count()).toBe(0);
		expect(await local.meta.count()).toBe(0);
		expect((await recoveredFor('ada')).map(textOf)).toEqual(['Left']);
		expect(await claimDevice('ned')).toBe(false);
		expect(deviceOwner()).toBe('ned');
	});

	it('finishes that when nobody signs in', async () => {
		engine.stop();
		await local.rows.put(row);
		await local.outbox.add({ ws, op: left, user: 'ada' });
		setOwner(null);
		session.noSession = true;
		await forgetEnded();
		session.noSession = false;
		expect(await local.rows.count()).toBe(0);
		// It is still there for whoever wrote it.
		expect((await local.outbox.toArray()).map((p) => p.user)).toEqual(['ada']);
	});

	it("shows nothing of another's edit that Recovered text had no room for, and keeps it", async () => {
		engine.stop();
		await wipeLocal();
		const part = { entity: 'note' as const, id: 'p9', values: left.fields, clocks: { title: '1' } };
		const rows = [{ ...part, made: true as const }];
		journal.keep({ key: 'x', ws, ops: [{ ...left, id: 'p9' }], rows, schema: 1, user: 'ned' });
		hold('ned', [{ ws, op: { ...left, opId: 'y' } }]);
		await releaseHeld('ada', [ws]);
		await engine.start([ws]);
		await engine.flush();
		expect(engine.replica(ws)?.get('note', 'p9')).toBeUndefined();
		expect(
			await local.rows
				.where('id')
				.equals('p9')
				.count()
				.catch(() => 0)
		).toBe(0);
		expect(pushed).toEqual([]);
		expect(journal.unfinished().map((e) => e.user)).toEqual(['ned']);
		expect(titles(heldFor('ned'))).toEqual(['Left']);
		expect(engine.pending).toBe(0);
		// Nor does this person's own signing out take its place.
		offline = true;
		await engine.mutate(ws, 'note', 'p1', { title: 'Mine' });
		const full = vi.spyOn(recoveredDB.texts, 'bulkAdd').mockRejectedValue(new Error('full'));
		const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
		await signOutHere(new Set(), async () => {});
		expect(titles(heldFor('ned'))).toEqual(['Left']);
		const waiting = (await local.outbox.toArray()).map((p) => `${p.user}: ${p.op.fields.title}`);
		expect(waiting.sort()).toEqual(['ada: Mine', 'ned: Left']);
		full.mockRestore();
		warned.mockRestore();
	});

	it("writes nothing in the next person's copy that was on its way in an old tab", async () => {
		slow = 60;
		const loading = engine.setNotebooks([ws, 'w2']);
		await new Promise((r) => setTimeout(r, 20));
		setOwner('ned');
		await loading;
		expect(await local.meta.get('w2')).toBeUndefined();
		await engine.mutate(ws, 'note', 'p8', { title: 'Late', created_by: 'ada' });
		await engine.unsent();
		expect(await local.rows.toArray()).toEqual([]);
		expect((await local.outbox.toArray()).map((p) => p.user)).toEqual(['ada']);
	});
});

describe('leaving with pictures not uploaded yet', () => {
	/** Someone's picture that waits here. */
	const add = (id: string, user = 'ada', notebook = ws) => {
		const what = { file: '', subnotebook: '', note: 'p1', name: `${id}.png`, mime: 'image/png' };
		const bytes = new Uint8Array([1, 2, 3]).buffer;
		return local.pictures.put({ id, ws: notebook, user, ...what, bytes });
	};
	const here = () => local.pictures.toCollection().primaryKeys();
	const files = async (user: string) => (await recoveredFor(user)).map((r) => r.file?.name);
	beforeEach(async () => {
		session.user = { id: 'ada' } as typeof session.user;
		setOwner('ada');
		await engine.mutate(ws, 'note', 'p1', { title: 'The quay' });
		await engine.flush();
		offline = true;
	});

	it('counts them in the warning, and deletes those agreed to and no others', async () => {
		await add('boat');
		let agreed: Parameters<typeof signOutHere>[0];
		expect(await warnOfUnsent((ids) => (agreed = ids))).toBe(true);
		expect(said()).toEqual(['1 change not sent yet. Signing out here deletes it.']);
		toasts.items[0].action!.run();
		await add('map');
		await signOutHere(agreed, async () => {});
		expect(await here()).toEqual(['map']);
		expect(said()).toContain('You were signed out. Sign in again to send 1 picture not sent yet.');
	});

	it('leaves them for the same person when the session ends, with what else waits', async () => {
		await engine.mutate(ws, 'note', 'p1', { title: 'The harbor' });
		await add('boat');
		await add('map');
		await sessionEnded();
		expect(await here()).toEqual(['boat', 'map']);
		expect(await local.rows.count()).toBe(0);
		expect(said()).toEqual([
			'You were signed out. Sign in again to send 1 change and 2 pictures not sent yet.'
		]);
		expect(await claimDevice('ada')).toBe(false);
		expect(await here()).toEqual(['boat', 'map']);
	});

	it('gives those of a notebook left since to Recovered text when they are back', async () => {
		await add('boat');
		await add('map', 'ada', 'w2');
		await sessionEnded();
		engine.user = 'ada';
		await releaseHeld('ada', [ws]);
		expect(await here()).toEqual(['boat']);
		expect(await files('ada')).toEqual(['map.png']);
	});

	it.each([true, false])(
		'gives them to whoever added them when someone else signs in, ended before: %s',
		async (ended) => {
			await add('boat');
			if (ended) await sessionEnded();
			expect(await claimDevice('ned')).toBe(!ended);
			expect(await here()).toEqual([]);
			expect(await files('ada')).toEqual(['boat.png']);
			expect(await files('ned')).toEqual([]);
		}
	);

	it('goes with the account, but not what is someone else’s', async () => {
		await add('boat');
		await add('theirs', 'ned');
		await signOutHere('all', async () => {});
		expect(await here()).toEqual(['theirs']);
	});
});

describe('signed out because the server was restored from a backup', () => {
	const DAY = 24 * 60 * 60 * 1000;
	/** Ada wrote a title that was sent, and Ben made the note. The session is over. */
	async function restored() {
		const clocks = { title: '1790000000000-0000-' + engine.device, body: '1790000000000-0000-ben' };
		const values = { title: 'The harbor', body: 'By Ben.', unfiled_by: 'ada', deleted_at: null };
		await local.rows.put({ ws, entity: 'note', id: 'p1', values, clocks });
		setOwner('ada');
		session.user = { id: 'ada' } as typeof session.user;
		epoch = 'later';
		await sessionEnded();
	}

	it('leaves the copy for the same person, and says so once', async () => {
		await restored();
		expect(engine.running).toBe(false);
		expect(await local.rows.count()).toBe(1);
		expect(deviceOwner()).toBe('ada');
		session.noSession = true;
		session.epoch = 'later';
		expect(await forgetEnded()).toBe(false);
		expect(said()).toHaveLength(1);
		expect(said()[0]).toContain('Sign in within 30 days with the same account');
		expect(await claimDevice('ada')).toBe(false);
		expect(await local.rows.count()).toBe(1);
	});

	it('gives an ordinary end when it was not', async () => {
		await local.rows.put({ ws, entity: 'note', id: 'p1', values: {}, clocks: {} });
		setOwner('ada');
		session.user = { id: 'ada' } as typeof session.user;
		await sessionEnded();
		expect(await local.rows.count()).toBe(0);
		expect(deviceOwner()).toBe(null);
	});

	it('waits for 30 days', async () => {
		await restored();
		session.noSession = true;
		session.epoch = 'later';
		const now = Date.now();
		const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 29 * DAY);
		expect(await forgetEnded()).toBe(false);
		vi.stubGlobal('fetch', async () => new Response());
		clock.mockReturnValue(now + 31 * DAY);
		expect(await forgetEnded()).toBe(true);
		clock.mockRestore();
		expect(await local.rows.count()).toBe(0);
		expect(said().join()).toContain('waited for you for 30 days, and is deleted now');
	});

	it('keeps for them what they wrote themselves when someone else signs in', async () => {
		await restored();
		session.epoch = 'later';
		expect(await claimDevice('ben')).toBe(true);
		expect(await local.rows.count()).toBe(0);
		expect(await recoveredFor('ben')).toEqual([]);
		const theirs = await recoveredFor('ada');
		expect(theirs.map(textOf)).toEqual(['The harbor']);
		expect(JSON.stringify(theirs)).not.toContain('By Ben');
		sayLeft('ben');
		expect(said().join()).toContain('Only that account can open it');
	});

	it('says nothing of where an email link was to lead, and leaves that for the link', () => {
		rememberNext('/settings');
		sayLeft('ada');
		expect(said()).toEqual([]);
		expect(localStorage.getItem('preston.next')).toContain('/settings');
	});
});
