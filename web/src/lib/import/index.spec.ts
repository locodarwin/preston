import { describe, expect, it } from 'vitest';
import { checkNotes } from './checking';
import { openPicked, readNotes } from './index';
import { zip } from './zipFixture';

const enc = new TextEncoder();
const word = zip({ '[Content_Types].xml': '<a/>', 'word/document.xml': '<a/>' });
const pick = (all: Record<string, string | Uint8Array>) =>
	openPicked(
		Object.entries(all).map(([path, b]) => ({
			path,
			bytes: typeof b === 'string' ? enc.encode(b) : b
		}))
	);

describe('what somebody picked', () => {
	it('is told by what is in it', async () => {
		expect((await pick({ 'a.zip': zip({ 'data/pages/a/b.txt': 'x' }) })).kind).toBe('dokuwiki');
		expect((await pick({ 'a.zip': zip({ 'b/a.md': 'x' }) })).kind).toBe('markdown');
		expect((await pick({ 'a.txt': 'x', 'b.txt': 'y' })).kind).toBe('markdown');
		expect((await pick({ 'a.html': '<p>x' })).kind).toBe('markdown');
		await expect(pick({ 'a.png': 'x' })).rejects.toThrow(/nothing in that this can read/);
		await expect(pick({})).rejects.toThrow(/No files/);
	});

	it('is refused when it is larger than an import takes', async () => {
		const huge = new Blob(['x']);
		Object.defineProperty(huge, 'size', { value: 501 << 20 });
		await expect(openPicked([{ path: 'a.zip', bytes: huge }])).rejects.toThrow(/larger than/);
	});

	it('is known for a Word file whatever its name', async () => {
		expect((await pick({ 'renamed.zip': word })).files[0].path).toBe('renamed.docx');
		await expect(pick({ 'a.rtf': '{\\rtf1' })).rejects.toThrow(/nothing in that/);
	});

	it('is read by its own reader, and can be posted from a worker', async () => {
		for (const [files, title] of [
			[{ 'a.md': '# One\n\nx' }, 'One'],
			[{ 'a.zip': zip({ 'data/pages/a/b.txt': '====== Bell ======\nx' }) }, 'Bell']
		] as [Record<string, string | Uint8Array>, string][]) {
			const seen: number[] = [];
			const out = structuredClone(
				await readNotes(await pick(files), { onProgress: (f) => seen.push(f) })
			);
			checkNotes(out);
			expect(out.notes.map((p) => p.title)).toContain(title);
			expect(seen.at(-1)).toBe(1);
			expect(seen).toEqual([...seen].sort((a, b) => a - b));
		}
	});

	it('stops when it is told to', async () => {
		const stop = new AbortController();
		const reading = readNotes(await pick({ 'a.md': 'word *more*\n\n'.repeat(20_000) }), {
			signal: stop.signal
		});
		stop.abort(new Error('stopped'));
		await expect(reading).rejects.toThrow('stopped');
	});
});
