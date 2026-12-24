import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeMarkdown } from '../docs/writeMarkdown';
import { askPieces, bitsOf, documentOf, plainOf, type Piece } from './pieces';

const source = (number: number, noteId: string, name: string, paragraph = '0.0.abc') => ({
	source: { number, notebookId: 'w', noteId, name, words: 'Words.', paragraph }
});
const answers = (chunks: string[], status = 200) =>
	vi.stubGlobal('fetch', async () => {
		const bytes = new TextEncoder();
		const body = new ReadableStream({
			start(c) {
				for (const chunk of chunks) c.enqueue(bytes.encode(chunk));
				c.close();
			}
		});
		return new Response(body, { status });
	});
const ask = async () => {
	const seen: Piece[] = [];
	const end = await askPieces('/x', {}, new AbortController().signal, (p) => seen.push(p));
	return { seen, end };
};

describe('an answer', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('is read however its lines are cut', async () => {
		answers([
			'{"text":"It ',
			'leaks"}\n\n{"te',
			'xt":"."}\n{"end":{"nothing":false,"linked":true}}\n'
		]);
		const { seen, end } = await ask();
		expect(seen).toEqual([{ text: 'It leaks' }, { text: '.' }]);
		expect(end.linked).toBe(true);
	});

	it('says what went wrong, before it and on the way', async () => {
		answers(['{"error":"unavailable","message":"Nobody there."}'], 503);
		await expect(ask()).rejects.toThrow('Nobody there.');
		answers(['{"text":"It"}\n{"error":"It went quiet."}\n']);
		await expect(ask()).rejects.toThrow('It went quiet.');
		answers(['{"text":"It"}\n']);
		await expect(ask()).rejects.toThrow('broke off');
	});

	it('numbers its sources as they come, and becomes a note', () => {
		const { bits, sources } = bitsOf([
			{ text: 'The *roof* ' },
			{ text: 'leaks' },
			source(7, 'a', 'Roof [old]'),
			source(7, 'a', 'Roof [old]'),
			{ text: '.\n\n- one <b>' },
			source(2, 'b', ''),
			{ text: '\n- two' },
			source(7, 'a', 'Roof [old]')
		]);
		expect(sources.map((s) => s.noteId)).toEqual(['a', 'b']);
		expect(bits.flatMap((b) => ('number' in b ? [b.number] : []))).toEqual([1, 2, 1]);
		expect(plainOf(bits)).toBe(
			'The *roof* leaks (Roof [old]).\n\n- one <b> (Untitled)\n- two (Roof [old])'
		);
		const md = writeMarkdown(documentOf(bits));
		expect(md).toContain('\\*roof\\*');
		expect(md).toContain('](/notes?note=a#p=0.0.abc)');
		expect(md.match(/^- /gm)).toHaveLength(2);
		expect(md).not.toMatch(/[^\\]<b>/);
	});
});
