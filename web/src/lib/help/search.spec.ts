import { describe, expect, it } from 'vitest';
import { folderApp } from '../markdownFolder/made.svelte';
import { HELP } from './index';
import { searchHelp, SHORTCUTS } from './search';

describe('searchHelp', () => {
	const first = (q: string) => searchHelp(q)[0];

	it('finds the topic first for a word it is about', () => {
		const hits = searchHelp('chapter');
		expect(hits[0]).toMatchObject({ topic: 'contents' });
		expect(hits[0].section).toBeUndefined();
		expect(hits.some((h) => h.topic === 'contents' && h.section === 'adding')).toBe(true);
	});

	it('finds the Markdown folder only where the app keeps one', () => {
		const found = () => searchHelp('markdown folder').some((h) => h.section === 'markdown-folder');
		expect(found()).toBe(false);
		folderApp.known = true;
		expect(found()).toBe(true);
		folderApp.known = false;
	});

	it('finds keyboard commands, which lead to the shortcuts', () => {
		const hit = searchHelp('rename').find((h) => h.command === 'section.rename');
		expect(hit).toMatchObject({ topic: SHORTCUTS, section: 'keys-section', title: 'Rename' });
	});

	it('finds a section by words from its title and keywords together', () => {
		expect(first('drag reorder')).toMatchObject({ topic: 'contents', section: 'moving' });
	});

	it('finds what people call things, not only the titles', () => {
		expect(first('trilogy')).toMatchObject({ topic: 'series' });
		expect(first('new library')).toMatchObject({
			topic: 'offline-and-sync',
			section: 'libraries'
		});
		expect(first('dark mode')).toMatchObject({ topic: 'themes' });
		expect(first('density')).toMatchObject({ topic: 'themes', section: 'choosing' });
		expect(first('font size')).toMatchObject({ topic: 'themes', section: 'choosing' });
		expect(searchHelp('theme editor').some((h) => h.section === 'editing')).toBe(true);
		for (const q of ['change shortcut', 'remap', 'keyboard'])
			expect(first(q)).toMatchObject({ topic: SHORTCUTS, title: 'Keyboard shortcuts' });
		expect(first('remap').command).toBeUndefined();
	});

	it('puts a topic first for its own name, and leaves out the ones not listed', () => {
		for (const t of HELP) {
			const hits = searchHelp(t.title);
			if (t.unlisted) {
				expect(
					hits.some((h) => h.topic === t.slug),
					t.title
				).toBe(false);
				continue;
			}
			expect(hits[0], t.title).toMatchObject({ topic: t.slug, title: t.title });
			expect(hits[0].section, t.title).toBeUndefined();
		}
	});

	it('still finds a lost phone, and the way around on one', () => {
		// The palette shows the first five.
		const five = searchHelp('phone')
			.slice(0, 5)
			.map((h) => `${h.topic}#${h.section ?? ''}`);
		expect(five).toContain('signing-in#lost');
		expect(five).toContain('touch-gestures#');
	});

	it('finds nothing for nothing', () => {
		expect(searchHelp('')).toEqual([]);
		expect(searchHelp('   ')).toEqual([]);
		expect(searchHelp('zzzzqx')).toEqual([]);
	});

	it('keeps the order of the index on ties, and stops at 20', () => {
		const hits = searchHelp('a');
		expect(hits.length).toBeLessThanOrEqual(20);
		for (let i = 1; i < hits.length; i++) expect(hits[i - 1].s).toBeGreaterThanOrEqual(hits[i].s);
	});
});
