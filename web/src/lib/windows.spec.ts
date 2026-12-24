// Settings changed in two windows of one browser while the server can't be reached: each
// writes down what it changed itself, and the next start has both.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const disk = new Map<string, string>();
beforeEach(() => {
	disk.clear();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => disk.get(k) ?? null,
		setItem: (k: string, v: string) => void disk.set(k, v),
		removeItem: (k: string) => void disk.delete(k)
	});
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/** A window with no connection, until it is given one. */
async function open() {
	vi.resetModules();
	const { api } = await import('./api/client');
	const sent: { theme?: unknown; patch?: unknown }[] = [];
	const offline = { on: true };
	for (const method of ['GET', 'PUT', 'PATCH', 'DELETE'] as const)
		vi.spyOn(api, method).mockImplementation((async (_: string, o: { body?: unknown }) => {
			if (offline.on) throw new TypeError('Failed to fetch');
			if (method === 'PUT') sent.push({ theme: o.body });
			if (method === 'PATCH') sent.push({ patch: o.body });
			return { data: { ...(o?.body as object), themes: [] }, response: new Response() };
		}) as never);
	const { preferences } = await import('./preferences.svelte');
	const { themes } = await import('./theme/themes.svelte');
	const { blank } = await import('./theme/document');
	preferences.connect('ada', null);
	themes.connect('ada');
	const make = (name: string) => ({ ...blank('calm'), name });
	return { preferences, themes, make, sent, offline };
}

it('keeps the preferences of both', async () => {
	const [one, two] = [await open(), await open()];
	one.preferences.set({ clock: '12' });
	two.preferences.set({ scheme: 'dark' });
	one.preferences.set({ clock: '24' });
	const { current } = (await open()).preferences;
	expect([current.clock, current.scheme]).toEqual(['24', 'dark']);
});

it('keeps the themes made in both, and those deleted gone', async () => {
	const first = await open();
	const old = first.make('Old');
	first.themes.put(old);
	// The server has that one.
	const stored = JSON.parse(disk.get('preston.themes')!);
	disk.set('preston.themes', JSON.stringify({ ...stored, unsaved: [] }));
	const [one, two] = [await open(), await open()];
	one.themes.put(one.make('Night'));
	two.themes.put(two.make('Day'));
	one.themes.remove(old.id);
	two.themes.put(two.make('Dusk'));
	const { themes } = await open();
	expect(themes.list.map((t) => t.name).sort()).toEqual(['Day', 'Dusk', 'Night']);
});

it('keeps the later of two choices of one preference, whatever else is chosen after', async () => {
	const [one, two] = [await open(), await open()];
	one.preferences.set({ clock: '12' });
	two.preferences.set({ clock: '24' });
	one.preferences.set({ scheme: 'dark' });
	const { current } = (await open()).preferences;
	expect([current.clock, current.scheme]).toEqual(['24', 'dark']);
	// Nor does it send the earlier one.
	one.offline.on = false;
	await one.preferences.save();
	expect(one.sent).toEqual([{ patch: { scheme: 'dark' } }]);
});

it('keeps the later of two changes of one theme, and one the server would not take', async () => {
	const first = await open();
	const theme = first.make('Night');
	first.themes.put(theme);
	const [one, two] = [await open(), await open()];
	one.themes.put({ ...theme, name: 'Late night' });
	two.themes.put({ ...theme, name: 'Midnight' });
	// The other window has another that was turned down.
	const full = two.make('One too many');
	const stored = JSON.parse(disk.get('preston.themes')!);
	stored.themes.push(full);
	stored.notSaved = { [full.id]: { code: 'too_many_themes', message: 'You have 50 themes.' } };
	disk.set('preston.themes', JSON.stringify(stored));
	one.themes.put(one.make('Dawn'));
	const { themes } = await open();
	expect(themes.list.map((t) => t.name).sort()).toEqual(['Dawn', 'Midnight', 'One too many']);
	expect(themes.notSaved[full.id]?.code).toBe('too_many_themes');
});

it('keeps a choice there was no room to write down, and sends that one', async () => {
	const one = await open();
	const theme = one.make('Night');
	one.preferences.set({ scheme: 'light' });
	one.themes.put(theme);
	const full = () => {
		throw new DOMException('No room.', 'QuotaExceededError');
	};
	vi.stubGlobal('localStorage', { ...localStorage, setItem: full });
	one.preferences.set({ scheme: 'dark' });
	one.themes.put({ ...theme, name: 'Midnight' });
	one.offline.on = false;
	await one.preferences.save();
	await one.themes.flush();
	expect(one.preferences.current.scheme).toBe('dark');
	expect(one.sent[0]).toEqual({ patch: { scheme: 'dark' } });
	expect(one.sent[1].theme).toMatchObject({ name: 'Midnight' });
});

it('keeps the lists folded in both', async () => {
	const layoutOf = async () => {
		vi.resetModules();
		return (await import('./layout.svelte')).layout;
	};
	const [one, two] = [await layoutOf(), await layoutOf()];
	one.setSidebarList('a', false);
	two.setSidebarList('b', false);
	one.setSidebarList('c', false);
	two.setSidebarList('b', true);
	const now = await layoutOf();
	expect(['a', 'b', 'c'].map((id) => now.sidebarListOpen(id))).toEqual([false, true, false]);
});
