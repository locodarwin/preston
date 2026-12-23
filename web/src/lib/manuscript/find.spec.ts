import { describe, expect, it } from 'vitest';
import { Finder } from './find.svelte';
import { Manuscript } from './manuscript';
import { Hub } from './memory';
import { Writer } from './sample';

describe('Find', () => {
	it('replaces in the whole book, though only its start is on the page yet', async () => {
		const hub = new Hub();
		const maker = hub.join({ id: 'x', name: '', color: 'gray' });
		const w = new Writer(maker);
		const one = w.add('chapter', null, 'One');
		for (let i = 0; i < 60; i++) w.add('scene', one, '', [`Tarn walked, and Tarn waited ${i}.`]);
		const source = hub.join({ id: 'anna', name: 'Anna', color: 'blue' });
		// As from the device's storage: a few at a time, a little later.
		const there = new Set<string>();
		const doc = source.doc.bind(source);
		source.doc = (id) => (there.has(id) ? doc(id) : undefined);
		source.load = async (ids) => {
			await new Promise((r) => setTimeout(r, 2));
			for (const id of ids) there.add(id);
		};
		const ms = await Manuscript.open(source);
		ms.layOut();
		expect(ms.complete).toBe(false);
		const find = new Finder(ms);
		find.query = { text: 'Tarn', matchCase: true, wholeWord: true, pattern: false };
		find.replacement = 'Aske';
		expect(await find.replaceAll()).toBe(120);
		const all = ms.state.doc.textBetween(0, ms.state.doc.content.size, ' ');
		expect(all.match(/Aske/g)).toHaveLength(120);
		expect(all).not.toContain('Tarn');
		find.destroy();
		ms.destroy();
	});
});
