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

async function open() {
	vi.resetModules();
	const { api } = await import('./api/client');
	for (const method of ['GET', 'PUT', 'PATCH', 'DELETE'] as const)
		vi.spyOn(api, method).mockRejectedValue(new TypeError('Failed to fetch'));
	const { preferences } = await import('./preferences.svelte');
	const { themes } = await import('./theme/themes.svelte');
	const { blank } = await import('./theme/document');
	preferences.connect('ada', null);
	themes.connect('ada');
	return { preferences, themes, make: (name: string) => ({ ...blank('calm'), name }) };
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
