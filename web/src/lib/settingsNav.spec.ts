import { describe, expect, it } from 'vitest';
import { settingsNav } from './settingsNav';

const notebook = {
	id: 'w1',
	name: 'Garden',
	slug: 'garden',
	role: 'owner' as 'owner' | 'guest',
	isPersonal: false
};

const labels = (local: boolean, instanceAdmin = true) =>
	settingsNav({ notebook, local, instanceAdmin }).flatMap((g) => g.items.map((i) => i.label));

describe('settingsNav', () => {
	it('offers tokens on this computer, for a program working there', () => {
		const here = labels(true);
		for (const label of ['Security', 'API tokens', 'Bots', 'Rules']) expect(here).toContain(label);
		expect(here).not.toContain('Admin');
		expect(here).not.toContain('Email to notes');
		expect(here).not.toContain('Language model');
		expect(labels(false)).toContain('Language model');
	});

	it('offers Admin on a server, to its admins only', () => {
		expect(labels(false)).toContain('Admin');
		expect(labels(false)).toContain('Email to notes');
		expect(labels(false, false)).not.toContain('Admin');
	});

	it("offers the desktop app's own page in its window alone", () => {
		const at = (desktop: boolean) =>
			settingsNav({ notebook, local: true, instanceAdmin: false, desktop })[0]!.items.at(-1)!.label;
		expect(at(true)).toBe('Desktop app');
		expect(at(false)).toBe('Rules');
	});

	it("shows a notebook's people to its members, and not to guests or in a personal one", () => {
		const of = (w: Partial<typeof notebook>) =>
			settingsNav({ notebook: { ...notebook, ...w }, local: false, instanceAdmin: false })
				.find((g) => g.id === 'notebook')
				?.items.map((i) => i.label);
		expect(of({})).toEqual(['General', 'People', 'Notebook themes']);
		expect(of({ role: 'guest' })).toEqual(['General', 'Notebook themes']);
		expect(of({ isPersonal: true })).toEqual(['General']);
	});
});
