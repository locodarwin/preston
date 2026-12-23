import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkBook, checkPages } from './checking';
import { openPicked, readBook, readPages, splitManuscript } from './index';
import { zip } from './zipFixture';

const enc = new TextEncoder();
const word = new Uint8Array(readFileSync(new URL('./fixtures/typed.docx', import.meta.url)));
const pick = (all: Record<string, string | Uint8Array>) =>
	openPicked(
		Object.entries(all).map(([path, b]) => ({
			path,
			bytes: typeof b === 'string' ? enc.encode(b) : b
		}))
	);

describe('what somebody picked', () => {
	it('is told by what is in it', async () => {
		expect((await pick({ 'a.docx': word })).kind).toBe('word');
		expect((await pick({ 'renamed.zip': word })).kind).toBe('word');
		expect((await pick({ 'a.zip': zip({ 'book/a.docx': word }) })).kind).toBe('word');
		expect((await pick({ 'a.zip': zip({ 'data/pages/a/b.txt': 'x' }) })).kind).toBe('dokuwiki');
		expect((await pick({ 'a.zip': zip({ 'b/a.md': 'x' }) })).kind).toBe('markdown');
		expect((await pick({ 'a.txt': 'x', 'b.txt': 'y' })).kind).toBe('markdown');
		await expect(pick({ 'a.docx': word, 'b.docx': word })).rejects.toThrow(/one Word file/);
		await expect(pick({ 'a.png': 'x' })).rejects.toThrow(/Choose a Word file/);
		await expect(pick({})).rejects.toThrow(/No files/);
	});

	it('says what to do with writing of another kind, whatever its name', async () => {
		const rich = '{\\rtf1\\ansi It rained.}';
		const open = zip({
			mimetype: 'application/vnd.oasis.opendocument.text',
			'content.xml': '<a/>'
		});
		const save = /save it as a Word document/;
		await expect(pick({ 'a.rtf': rich })).rejects.toThrow(save);
		await expect(pick({ 'a.odt': open })).rejects.toThrow(save);
		await expect(pick({ 'a.html': '<p>x' })).rejects.toThrow(save);
		const read = async (b: string | Uint8Array) => readBook(await pick({ 'a.docx': b }));
		await expect(read(rich)).rejects.toThrow(save);
		await expect(read(open)).rejects.toThrow(save);
		await expect(read('<!DOCTYPE html><p>x')).rejects.toThrow(save);
		await expect(read('')).rejects.toThrow(/is empty/);
		await expect(read('It rained.')).rejects.toThrow(/may be damaged/);
		await expect(read(word.slice(0, word.length / 2))).rejects.toThrow(/may be damaged/);
	});

	it('is read by its own reader, and can be posted from a worker', async () => {
		for (const picked of [await pick({ 'a.docx': word }), await pick({ 'a.md': '# One\n\nx' })]) {
			const seen: number[] = [];
			const m = structuredClone(await readBook(picked, { onProgress: (f) => seen.push(f) }));
			checkBook(splitManuscript(m));
			expect(seen.at(-1)).toBe(1);
			expect(seen).toEqual([...seen].sort((a, b) => a - b));
		}
		const wiki = await pick({ 'a.zip': zip({ 'data/pages/a/b.txt': '====== Bell ======\nx' }) });
		const seen: number[] = [];
		const out = structuredClone(await readPages(wiki, { onProgress: (f) => seen.push(f) }));
		checkPages(out);
		expect(out.pages.map((p) => p.title)).toContain('Bell');
		expect(seen).toEqual([...seen].sort((a, b) => a - b));
		await expect(readPages(await pick({ 'a.docx': word }))).rejects.toThrow(/as a book/);
	});

	it('stops when it is told to', async () => {
		const stop = new AbortController();
		const reading = readBook(await pick({ 'a.md': 'word *more*\n\n'.repeat(20_000) }), {
			signal: stop.signal
		});
		stop.abort(new Error('stopped'));
		await expect(reading).rejects.toThrow('stopped');
	});
});
