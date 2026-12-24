import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { readFileSync } from 'node:fs';
import { preferences } from '../preferences.svelte';
import { linkWords } from '../docs/mentions';
import { fullName, shownName } from '../noteName';
import { saysNothing } from '../sync/blankNotes';
import { setSubnotebookDeleted } from '../sync/data';
import { fromBase64 } from '../sync/docRows';
import { LiveDoc } from '../sync/docs';
import { deviceClock } from '../sync/deviceClock';
import { engine } from '../sync/engine.svelte';
import type { FieldKind } from '../sync/entities';
import { FRAGMENT } from '../sync/liveBody';
import {
	addNoteField,
	createNote,
	createTemplate,
	deleteNote,
	moveNote,
	setFieldValue,
	setNoteLock,
	setNoteTemplate,
	setNoteTitle,
	updateTemplate
} from '../sync/notes';
import type { Row } from '../sync/replica.svelte';
import { isUnmade } from '../sync/unmade';
import { addDays, dayNow, isDay } from './days';
import { DAILY_NAME, dailySubnotebookId, dayNoteId } from './ids';
import { DaySession } from './session.svelte';
import { isUntouched, seedOf, SEED_CLIENTS } from './start';
import { today } from './today.svelte';
import { setUsedUp } from './usedUp.svelte';
import { dailyHome, isDailyHome, keptDaily, noteOfDay } from './where';

const DAY = '2026-12-22';
const TEXT = '## Done\n\n## Next';
const NO_CLOCK = '0000000000000-0000';

/** One device: a notebook of its own, under the same ID as the other's once their rows are put together. */
let open: string[] = [];
function device(name = `daily-${Math.random()}`) {
	engine.sample(name, []);
	open.push(name);
	return name;
}
const lib = (ws: string) => engine.replica(ws)!;
const session = (ws: string, day = DAY) => {
	const one = new DaySession(ws, day, noteOfDay(ws, day).id);
	one.follow();
	return one;
};
const shown = (s: DaySession) => {
	const doc = new LiveDoc(s.ws, s.id);
	doc.sync(lib(s.ws).noteUpdates(s.id));
	if (s.begin) doc.begin(s.begin);
	return doc;
};
const says = (doc: Y.Doc) =>
	doc
		.getXmlFragment(FRAGMENT)
		.toArray()
		.map((p) => (p as Y.XmlElement).toArray().join(''));
const write = (doc: LiveDoc, text: string) => {
	const p = new Y.XmlElement('paragraph');
	p.push([new Y.XmlText(text)]);
	doc.fragment.push([p]);
};
/** What a note says, by its rows alone. */
const said = (ws: string, id: string) => {
	const doc = new Y.Doc();
	for (const r of lib(ws).noteUpdates(id)) Y.applyUpdate(doc, fromBase64(String(r.values.data)));
	return says(doc);
};
async function template(ws: string, body = TEXT, fields: [string, FieldKind][] = []) {
	const id = await createTemplate(ws, 'Day');
	const own = fields.map(([name, kind]) => ({ id: name.toLowerCase(), name, kind }));
	await updateTemplate(ws, id, { body, tags: ['journal'], fields: own });
	preferences.current.dailyTemplates = { ...preferences.current.dailyTemplates, [ws]: id };
	return id;
}
/** Every row of a device, as the other hears of them. */
const rowsOf = (ws: string): Row[] =>
	[...lib(ws).rows.values()].map((r) => JSON.parse(JSON.stringify(r)) as Row);
const hears = (ws: string, rows: Row[]) => {
	for (const r of rows) lib(ws).remote(r.entity, r.id, r.values, r.clocks);
};

/** The device's clock says so, and so does the server. */
function itIs(when: string) {
	vi.setSystemTime(new Date(when));
	deviceClock.learn(Date.now(), Date.now());
}

beforeEach(() => {
	vi.useFakeTimers();
	itIs('2026-12-22T10:00:00');
	engine.user = 'ada';
	preferences.current.dailyTemplates = {};
	open = [];
});
afterEach(() => {
	vi.runOnlyPendingTimers();
	vi.useRealTimers();
	for (const ws of open) engine.dropSample(ws);
	engine.user = null;
});

describe('a day', () => {
	it('is there without a row, and leaves none when nothing is written', async () => {
		const ws = device();
		await template(ws);
		const before = lib(ws).rows.size;
		const s = session(ws);
		const doc = shown(s);
		expect(says(doc.ydoc)).toEqual(['Done', 'Next']);
		expect(s.note).toMatchObject({ day: DAY, title: '', tags: ['journal'] });
		// A space typed and taken out, or some of the template's text taken out and put back, is nothing yet.
		const p = doc.fragment.get(0) as Y.XmlElement;
		(p.get(0) as Y.XmlText).insert(0, 'x');
		(p.get(0) as Y.XmlText).delete(0, 1);
		await doc.close();
		s.leave();
		expect(lib(ws).rows.size).toBe(before);
	});

	it('is made at the first letter, in a subnotebook of its own, with the template and then the letter', async () => {
		const ws = device();
		const from = await template(ws);
		const s = session(ws);
		const doc = shown(s);
		write(doc, 'S');
		expect(s.made).toBeUndefined();
		await vi.advanceTimersByTimeAsync(500);
		const home = dailySubnotebookId(ws, 'ada');
		expect(s.made).toMatchObject({ day: DAY, subnotebookId: home, templateId: from, title: '' });
		expect(lib(ws).subnotebook(home)?.name).toBe(DAILY_NAME);
		expect(isDailyHome(ws, home)).toBe(true);
		expect(said(ws, s.id)).toEqual(['Done', 'Next', 'S']);
		expect(lib(ws).noteUpdates(s.id)).toHaveLength(2);
		// How it starts is under the earliest clock, and that it is there, and since when, is not.
		const { clocks } = lib(ws).get('note', s.id)!;
		for (const k of ['title', 'day', 'subnotebook_id', 'tags', 'sort_key', 'template_id'])
			expect(clocks[k], k).toMatch(new RegExp(`^${NO_CLOCK}`));
		for (const k of ['deleted_at', 'created_by']) expect(clocks[k], k).not.toMatch(NO_CLOCK);
		expect(lib(ws).get('subnotebook', home)!.clocks.name).toMatch(NO_CLOCK);
		expect(new Date(s.made!.createdAt).getFullYear()).toBe(2026);
		expect(isUnmade(s.id)).toBe(false);
		write(doc, 'T');
		await doc.close();
		expect(said(ws, s.id)).toEqual(['Done', 'Next', 'S', 'T']);
		s.leave();
		expect(s.made).toBeDefined();
	});

	it('is made by whatever else is done to it or put on it, and that stays', async () => {
		const things: Record<string, (ws: string, id: string) => unknown> = {
			'a title': (ws, id) => setNoteTitle(ws, id, 'First snow', { typing: true }),
			'a tag': (ws, id) => engine.mutate(ws, 'note', id, { tags: ['journal', 'trip'] }),
			"the template's field": (ws, id) => setFieldValue(ws, `${id}`, 'x'),
			'a field of its own': (ws, id) => addNoteField(ws, id, { name: 'Mood', kind: 'short_text' }),
			'a lock': (ws, id) => setNoteLock(ws, id, true),
			'a note under it': (ws, id) =>
				createNote(ws, { subnotebookId: null, parentId: id, title: 'Under' })
		};
		for (const [what, act] of Object.entries(things)) {
			const ws = device();
			await template(ws, TEXT, [['Weather', 'short_text']]);
			const s = session(ws);
			const id = what === "the template's field" ? s.fields[0].id : s.id;
			await act(ws, id);
			expect(s.made, what).toBeDefined();
			expect(
				lib(ws)
					.noteFields(s.id)
					.map((f) => f.name),
				what
			).toContain('Weather');
			expect(said(ws, s.id), what).toEqual(['Done', 'Next']);
			s.leave();
			expect(s.made, what).toBeDefined();
			if (what === 'a note under it')
				expect(keptDaily(ws).list.map(shownName)).toEqual(['Tuesday, December 22', 'Under']);
			if (what === "the template's field") expect(lib(ws).noteFields(s.id)[0].value).toBe('x');
		}
	});

	it('that was made and has nothing in it goes when it is left, and the next letter brings it back', async () => {
		const ws = device();
		await template(ws, TEXT, [['Weather', 'short_text']]);
		const s = session(ws);
		s.make();
		expect(s.made).toBeDefined();
		expect(isUntouched(ws, s.made!)).toBe(true);
		s.leave();
		expect(s.made).toBeUndefined();
		const again = session(ws);
		expect(again.id).toBe(s.id);
		expect(again.state).toBe('unmade');
		const doc = shown(again);
		expect(says(doc.ydoc)).toEqual(['Done', 'Next']);
		write(doc, 'Snow');
		await doc.close();
		expect(said(ws, s.id)).toEqual(['Done', 'Next', 'Snow']);
		expect(lib(ws).noteFields(s.id)).toHaveLength(1);
		again.leave();
		expect(again.made).toBeDefined();
	});

	it('has nothing in it either with a letter typed under its template and taken out again', async () => {
		const ws = device();
		await template(ws);
		const s = session(ws);
		const doc = shown(s);
		write(doc, 'x');
		await doc.flush();
		expect(s.made).toBeDefined();
		const line = doc.fragment.get(2) as Y.XmlElement;
		(line.get(0) as Y.XmlText).delete(0, 1);
		await doc.close();
		s.leave();
		expect(s.made).toBeUndefined();
	});

	it('with something in it stays in the trash until it is restored, and so does the subnotebook', async () => {
		const ws = device();
		const s = session(ws);
		const doc = shown(s);
		write(doc, 'Snow');
		await doc.close();
		await deleteNote(ws, s.id);
		expect(session(ws).state).toBe('trash');
		expect(isUnmade(s.id)).toBe(false);
		await setSubnotebookDeleted(ws, dailyHome(ws).id, true);
		const other = session(ws, '2026-12-21');
		expect(other.state).toBe('home in trash');
		expect(isUnmade(other.id)).toBe(false);
		await setSubnotebookDeleted(ws, dailyHome(ws).id, false);
		expect(session(ws, '2026-12-21').state).toBe('unmade');
	});

	it('is the same note with another title, elsewhere and under another; an ID used up gives way to the next', async () => {
		const ws = device();
		const s = session(ws);
		await setNoteTitle(ws, s.id, 'First snow');
		const over = await createNote(ws, { subnotebookId: null, title: 'Winter' });
		await moveNote(ws, s.id, { subnotebookId: null, parentId: over, before: null, after: null });
		expect(session(ws)).toMatchObject({ id: s.id, state: 'there' });
		expect(keptDaily(ws).list.map((n) => n.id)).toEqual([s.id]);
		const later = noteOfDay(ws, '2026-12-23').id;
		setUsedUp(later);
		setUsedUp(dailySubnotebookId(ws, 'ada'));
		const next = session(ws, '2026-12-23');
		expect(next.id).toBe(dayNoteId(ws, 'ada', '2026-12-23', 2));
		next.make();
		expect(next.made?.subnotebookId).toBe(dailySubnotebookId(ws, 'ada', 1));
	});

	it('takes the next ID when its own was emptied for good and kept for a picture, and offers no Restore', async () => {
		const ws = device();
		const s = session(ws);
		s.make();
		const home = dailyHome(ws).id;
		await setNoteTitle(ws, s.id, 'First snow');
		// As the server tells it after a purge: deleted, and with nothing in it.
		const at = new Date().toISOString();
		const emptied = { deleted_at: at, sort_key: '' };
		const clocks = Object.fromEntries(
			['deleted_at', 'sort_key', 'title', 'name'].map((f) => [f, '9999999999999-0000-server'])
		);
		lib(ws).remote('note', s.id, { ...emptied, title: '' }, clocks);
		lib(ws).remote('subnotebook', home, { ...emptied, name: '' }, clocks);
		expect(lib(ws).get('note', s.id)?.values).toMatchObject(emptied);
		const next = session(ws);
		expect(next).toMatchObject({
			id: dayNoteId(ws, 'ada', DAY, 2),
			state: 'unmade',
			trashedHome: null
		});
		await setNoteTitle(ws, next.id, 'Second snow');
		expect(next.made?.subnotebookId).toBe(dailySubnotebookId(ws, 'ada', 2));
		expect(lib(ws).get('note', s.id)?.values.deleted_at).toBe(at);
		expect(lib(ws).get('subnotebook', home)?.values.deleted_at).toBe(at);
	});

	it('that was begun with one template goes on with it, and has nothing of one chosen since', async () => {
		const ws = device();
		const first = await template(ws, TEXT, [['Weather', 'short_text']]);
		const s = session(ws);
		s.make();
		s.leave();
		await template(ws, '## Plans', [['Mood', 'short_text']]);
		const again = session(ws);
		const doc = shown(again);
		expect(says(doc.ydoc)).toEqual(['Done', 'Next']);
		expect(again.fields.map((f) => f.name)).toEqual(['Weather']);
		write(doc, 'mine');
		await doc.close();
		expect(said(ws, s.id)).toEqual(['Done', 'Next', 'mine']);
		expect(again.made).toMatchObject({ templateId: first });
		expect(
			lib(ws)
				.noteFields(s.id)
				.map((f) => f.name)
		).toEqual(['Weather']);
	});

	it('that was emptied stays so when it is written in again', async () => {
		const ws = device();
		await template(ws);
		const s = session(ws);
		s.make();
		const doc = shown(s);
		doc.fragment.delete(0, doc.fragment.length);
		await doc.close();
		s.leave();
		expect(s.made).toBeUndefined();
		const again = session(ws);
		const one = shown(again);
		expect(says(one.ydoc)).toEqual([]);
		write(one, 'own');
		await one.close();
		expect(said(ws, s.id)).toEqual(['own']);
	});

	it('has another template once it is given one, without the empty fields of the first', async () => {
		const ws = device();
		await template(ws, TEXT, [['Weather', 'short_text']]);
		const s = session(ws);
		await setNoteTemplate(ws, s.id, null);
		expect(lib(ws).noteFields(s.id)).toEqual([]);
		expect(s.made?.templateId).toBeNull();
	});
});

describe('one day on two devices that are apart', () => {
	/** The same notebook on both, by its ID: samples are told apart by theirs, so rows are carried over. */
	async function both(first: string | null, second: string | null) {
		const ws = device();
		const make = async (body: string | null, act: (doc: LiveDoc) => void) => {
			lib(ws).replaceAll([]);
			preferences.current.dailyTemplates = {};
			if (body !== null) await template(ws, body);
			const s = session(ws);
			const doc = shown(s);
			act(doc);
			await doc.close();
			s.leave();
			return rowsOf(ws).filter((r) => r.entity !== 'note_template');
		};
		const together = (...all: Row[][]) => {
			lib(ws).replaceAll([]);
			for (const rows of all) hears(ws, rows);
			return said(ws, dayNoteId(ws, 'ada', DAY));
		};
		return { ws, make, together, first, second };
	}
	const into = (doc: LiveDoc, line: number, text: string) =>
		((doc.fragment.get(line) as Y.XmlElement).get(0) as Y.XmlText).insert(4, text);

	it('has the template once, and all that was typed on both', async () => {
		const { ws, make, together } = await both(TEXT, TEXT);
		const a = await make(TEXT, (d) => write(d, 'From the phone.'));
		const b = await make(TEXT, (d) => into(d, 0, ' today'));
		for (const all of [
			[a, b],
			[b, a],
			[a, b, a],
			[b, a, b]
		]) {
			const text = together(...all);
			expect(text).toEqual(['Done today', 'Next', 'From the phone.']);
		}
		expect(lib(ws).subnotebooks()).toHaveLength(1);
		expect(lib(ws).allNotes()).toHaveLength(1);
	});

	it('keeps both texts when one had no template, or an older one', async () => {
		const { make, together } = await both(null, null);
		const a = await make(TEXT, (d) => into(d, 1, ' week'));
		const none = await make(null, (d) => write(d, 'Typed with no template.'));
		const old = await make('## Done', (d) => write(d, 'Under the old one.'));
		for (const all of [
			[a, none, old],
			[old, none, a]
		]) {
			const text = together(...all);
			for (const line of ['Next week', 'Typed with no template.', 'Under the old one.'])
				expect(text).toContain(line);
		}
	});

	it('does not bring back what was deleted of the template, when it comes once more', async () => {
		const { ws, make, together } = await both(TEXT, TEXT);
		const a = await make(TEXT, (d) => {
			d.fragment.delete(1, 1);
			write(d, 'Only this.');
		});
		const b = await make(TEXT, (d) => write(d, 'And this.'));
		for (const all of [
			[a, b],
			[b, a]
		]) {
			const text = together(...all);
			expect(text).not.toContain('Next');
			expect(text).toEqual(expect.arrayContaining(['Done', 'Only this.', 'And this.']));
		}
		// Opened again, it isn't put in either.
		await template(ws);
		const doc = shown(session(ws));
		expect(says(doc.ydoc)).not.toContain('Next');
		await doc.close();
	});

	it('shows the note as it was begun elsewhere, and sends nothing for having shown a template', async () => {
		const { ws, make } = await both(null, TEXT);
		const elsewhere = await make(null, (d) => write(d, 'Begun elsewhere.'));
		lib(ws).replaceAll([]);
		await template(ws);
		const s = session(ws);
		const doc = shown(s);
		hears(ws, elsewhere);
		s.follow();
		expect(isUnmade(s.id)).toBe(false);
		doc.sync(lib(ws).noteUpdates(s.id));
		// The editor is drawn again then.
		expect(doc.isOnlyBegun).toBe(true);
		await doc.close();
		expect(said(ws, s.id)).toEqual(['Begun elsewhere.']);
		// Typed on what it showed before it heard: that goes along.
		lib(ws).replaceAll([]);
		await template(ws);
		const typed = session(ws);
		const late = shown(typed);
		into(late, 0, ' here');
		hears(ws, elsewhere);
		typed.follow();
		late.sync(lib(ws).noteUpdates(s.id));
		expect(late.isOnlyBegun).toBe(false);
		await late.close();
		expect(said(ws, s.id)).toEqual(expect.arrayContaining(['Begun elsewhere.', 'Done here']));
	});

	it('has the title, place and tags given on one, also when the other makes it later', async () => {
		const { ws, make, together } = await both(null, null);
		const id = dayNoteId(ws, 'ada', DAY);
		const a = await make(null, (d) => {
			write(d, 'Snow');
			void d.flush();
			void setNoteTitle(ws, id, 'First snow');
			void engine.mutate(ws, 'note', id, {
				tags: ['trip'],
				subnotebook_id: null,
				unfiled_by: 'ada'
			});
			void engine.mutate(ws, 'subnotebook', dailyHome(ws).id, { name: 'Journal' });
		});
		vi.advanceTimersByTime(60_000);
		const b = await make(null, (d) => write(d, 'Ice'));
		for (const all of [
			[a, b],
			[b, a]
		]) {
			expect(together(...all)).toEqual(expect.arrayContaining(['Snow', 'Ice']));
			expect(lib(ws).note(id)).toMatchObject({
				title: 'First snow',
				tags: ['trip'],
				subnotebookId: null
			});
			expect(dailyHome(ws).home?.name).toBe('Journal');
		}
	});
});

describe("a template's text as an update", () => {
	it('is the same on every device and build, and is under a client no window types as', () => {
		const { seeds } = JSON.parse(readFileSync('../shared/seed-vectors.json', 'utf8')) as {
			seeds: { markdown: string; update: string }[];
		};
		for (const { markdown, update } of seeds) {
			expect(seedOf(markdown), markdown).toBe(update);
			const { structs, ds } = Y.decodeUpdate(fromBase64(update));
			expect(ds.clients.size).toBe(0);
			for (const s of structs) {
				expect(s.id.client).toBeGreaterThanOrEqual(SEED_CLIENTS);
				expect(Number.isSafeInteger(s.id.client)).toBe(true);
			}
		}
		for (let i = 0; i < 2000; i++) expect(new Y.Doc().clientID).toBeLessThan(SEED_CLIENTS);
		expect(seedOf('')).toBeNull();
		expect(seedOf(' \n')).toBeNull();
		expect(seedOf('One')).not.toBe(seedOf('Two'));
		// Two that say other things are other clients', so that both stay.
		const doc = new Y.Doc();
		for (const md of ['One', 'Two']) Y.applyUpdate(doc, fromBase64(seedOf(md)!));
		expect(says(doc).sort()).toEqual(['One', 'Two']);
		expect(saysNothing(doc)).toBe(false);
	});
});

describe('what day it is', () => {
	const zone = process.env.TZ;
	afterEach(() => {
		process.env.TZ = zone;
	});

	it('is the date where the person is, and one that is kept stays the same elsewhere', () => {
		itIs('2026-12-22T23:30:00Z');
		const days: Record<string, string> = {
			'America/Los_Angeles': '2026-12-22',
			'Europe/Rome': '2026-12-23',
			'Pacific/Kiritimati': '2026-12-23',
			'Pacific/Pago_Pago': '2026-12-22'
		};
		for (const [tz, day] of Object.entries(days)) {
			process.env.TZ = tz;
			expect(dayNow(), tz).toBe(day);
			expect(shownName({ title: '', body: '', day: DAY }), tz).toBe('Tuesday, December 22');
		}
	});

	it('goes one day on or back also where a day has 23 hours or 25, or begins at one', () => {
		for (const [tz, around] of [
			['America/New_York', '2026-03-08'],
			['America/New_York', '2026-11-01'],
			['America/Santiago', '2026-09-06'],
			['Europe/Rome', '2026-03-29']
		]) {
			process.env.TZ = tz;
			let day = addDays(around, -3);
			for (let i = 0; i < 6; i++) {
				const next = addDays(day, 1);
				expect(isDay(next), `${tz} ${next}`).toBe(true);
				expect(next > day).toBe(true);
				expect(addDays(next, -1)).toBe(day);
				day = next;
			}
			expect(day).toBe(addDays(around, 3));
		}
		expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
		for (const no of ['2026-02-30', '2026-13-01', 'list', '', '2026-1-1', null])
			expect(isDay(no), String(no)).toBe(false);
	});

	beforeEach(() => {
		vi.stubGlobal('addEventListener', () => {});
		vi.stubGlobal('removeEventListener', () => {});
		vi.stubGlobal('document', { addEventListener() {}, removeEventListener() {} });
	});
	afterEach(() => vi.unstubAllGlobals());

	it('changes at midnight while a page follows it, and when a clock that was wrong is set', () => {
		for (const [tz, at] of [
			['America/New_York', '2026-12-22T23:59:58'],
			['America/New_York', '2026-10-31T23:59:58'],
			['America/Santiago', '2026-09-05T23:59:58']
		]) {
			process.env.TZ = tz;
			itIs(at);
			const stop = today.follow();
			const was = today.day;
			expect(was).toBe(at.slice(0, 10));
			vi.advanceTimersByTime(1000);
			expect(today.day).toBe(was);
			vi.advanceTimersByTime(1500);
			expect(today.day, tz).toBe(addDays(was, 1));
			// Every night it is open, not only the first.
			vi.advanceTimersByTime(25 * 3600_000);
			expect(today.day, tz).toBe(addDays(was, 2));
			// Two days ahead all along, as the server says once it is heard.
			deviceClock.learn(new Date(`${was}T12:00:00`).getTime(), Date.now());
			vi.advanceTimersByTime(15_000);
			expect(today.day, tz).toBe(was);
			stop();
		}
	});
});

describe("a day's name", () => {
	it('is its date until it has a title, with the year where it is kept', () => {
		const note = { title: '', body: 'Snow.', day: DAY };
		expect(shownName(note)).toBe('Tuesday, December 22');
		expect(fullName(note)).toBe('Tuesday, December 22, 2026');
		expect(shownName({ ...note, title: 'First snow' })).toBe('First snow');
		expect(shownName({ ...note, day: '2025-12-22' })).toBe('Monday, December 22, 2025');
		preferences.current.dateFormat = 'day-month';
		expect(fullName(note)).toMatch(/^Tuesday,? 22 December 2026$/);
		preferences.current.dateFormat = 'iso';
		expect(fullName(note)).toBe('Tuesday, 2026-12-22');
		preferences.current.dateFormat = 'auto';
	});

	it('is in a link as the server knows it, also where dates are in another language', () => {
		const note = { title: '', body: 'Snow.', day: DAY };
		expect(linkWords(note)).toBe('Tuesday, December 22, 2026');
		expect(linkWords({ ...note, title: 'First snow' })).toBe('First snow');
		expect(linkWords({ title: '', body: 'Snow.' })).toBe('Snow.');
		const write = Date.prototype.toLocaleDateString;
		const german = vi.spyOn(Date.prototype, 'toLocaleDateString').mockImplementation(function (
			this: Date,
			locale,
			options
		) {
			return write.call(this, locale ?? 'de-DE', options);
		});
		expect(fullName(note)).toBe('Dienstag, 22. Dezember 2026');
		expect(linkWords(note)).toBe(DAY);
		german.mockRestore();
	});
});
