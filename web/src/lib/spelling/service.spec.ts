import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { answer, type Port, type ReadFile } from './messages.js';
import { Spelling } from './service.js';

const folder = new URL('../../../static/dictionaries/', import.meta.url);
const fromDisk: ReadFile = async (url) =>
	new Uint8Array(await readFile(new URL(url.replace(/^\/dictionaries\//, ''), folder)));

/** Two ends of a line, with the worker's half answering at the far one. */
function line(readFile: ReadFile) {
	const near: Port & { asked: string[] } = {
		asked: [],
		onmessage: null,
		postMessage(message) {
			near.asked.push((message as { kind: string }).kind);
			// Copied, as a real worker's messages are.
			const data = structuredClone(message);
			queueMicrotask(() => far.onmessage?.({ data } as MessageEvent));
		}
	};
	const far: Port = {
		onmessage: null,
		postMessage(message) {
			const data = structuredClone(message);
			queueMicrotask(() => near.onmessage?.({ data } as MessageEvent));
		}
	};
	answer(far, readFile);
	return near;
}

function service(readFile = fromDisk) {
	const lines: ReturnType<typeof line>[] = [];
	const connect = () => {
		lines.push(line(readFile));
		return lines.at(-1)!;
	};
	return { spelling: new Spelling({ connect, readFile }), lines };
}

describe('Spelling', () => {
	it('loads a language and checks words', async () => {
		const { spelling } = service();
		expect(spelling.status).toBe('off');
		expect(await spelling.check(['teh'])).toBe(false);
		expect(await spelling.setLanguage('en-US')).toBe('ready');
		expect(await spelling.check(['the', 'teh', 'well-knwon'])).toBe(true);
		expect(['the', 'teh', 'well-knwon'].map((key) => spelling.known(key))).toEqual([0, 1, 2]);
		expect(spelling.known('unasked')).toBeUndefined();
		expect((await spelling.suggest('teh'))[0]).toBe('the');
	});

	it('asks about a word once', async () => {
		const { spelling, lines } = service();
		await spelling.setLanguage('en-US');
		await spelling.check(['lantern', 'lantern']);
		await spelling.check(['lantern']);
		expect(lines[0].asked).toEqual(['load', 'check']);
	});

	it('forgets its answers when a list changes, and only then', async () => {
		const { spelling } = service();
		await spelling.setLanguage('en-US');
		await spelling.check(['Ysolde']);
		expect(spelling.known('Ysolde')).toBe(1);
		const heard = vi.fn();
		spelling.subscribe(heard);
		spelling.setLists([{ id: 'notebook', words: ['Ysolde'] }]);
		expect(spelling.known('Ysolde')).toBeUndefined();
		await spelling.check(['Ysolde']);
		expect(spelling.known('Ysolde')).toBe(0);
		spelling.setLists([{ id: 'notebook', words: ['Ysolde'] }]);
		expect(spelling.known('Ysolde')).toBe(0);
		expect(heard).toHaveBeenCalledTimes(1);
	});

	it('does not keep an answer from before a list changed', async () => {
		const { spelling } = service();
		await spelling.setLanguage('en-US');
		const asked = spelling.check(['Ysolde']);
		spelling.setLists([{ id: 'notebook', words: ['Ysolde'] }]);
		expect(await asked).toBe(false);
		expect(spelling.known('Ysolde')).toBeUndefined();
	});

	it('keeps lists given before the language', async () => {
		const { spelling } = service();
		spelling.setLists([{ id: 'notebook', words: ['Ysolde'] }]);
		await spelling.setLanguage('en-GB');
		await spelling.check(['Ysolde', 'colour']);
		expect([spelling.known('Ysolde'), spelling.known('colour')]).toEqual([0, 0]);
	});

	it('changes language, and the last one asked for wins', async () => {
		const { spelling } = service();
		const first = spelling.setLanguage('en-US');
		const second = spelling.setLanguage('en-AU');
		await Promise.all([first, second]);
		expect(spelling.status).toBe('ready');
		expect(spelling.language?.tag).toBe('en-GB');
		await spelling.check(['colour', 'color']);
		expect([spelling.known('colour'), spelling.known('color')]).toEqual([0, 1]);
	});

	it('says so when there is no dictionary', async () => {
		const { spelling } = service();
		expect(await spelling.setLanguage('fi')).toBe('no-dictionary');
		expect(await spelling.check(['talo'])).toBe(false);
		expect(await spelling.suggest('talo')).toEqual([]);
		expect(await spelling.setLanguage('en')).toBe('ready');
	});

	it('fails without its files, and works once they are there', async () => {
		let there = false;
		const { spelling } = service((url) =>
			there ? fromDisk(url) : Promise.reject(new Error('offline'))
		);
		expect(await spelling.setLanguage('en-US')).toBe('failed');
		there = true;
		expect(await spelling.setLanguage('en-US')).toBe('ready');
	});

	it('starts again after the worker stops', async () => {
		const { spelling, lines } = service();
		await spelling.setLanguage('en-US');
		const asked = spelling.check(['lantern']);
		(lines[0] as unknown as { onerror: () => void }).onerror();
		expect(await asked).toBe(false);
		expect(spelling.status).toBe('failed');
		expect(await spelling.setLanguage('en-US')).toBe('ready');
		expect(lines).toHaveLength(2);
	});

	it('gives up on suggestions that do not come', async () => {
		vi.useFakeTimers();
		try {
			const { spelling, lines } = service();
			await spelling.setLanguage('en-US');
			lines[0].postMessage = () => {};
			const asked = spelling.suggest('teh', { milliseconds: 100 });
			await vi.advanceTimersByTimeAsync(2000);
			expect(await asked).toEqual([]);
		} finally {
			vi.useRealTimers();
		}
	});
});
