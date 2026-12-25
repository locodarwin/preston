import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeMarkdown } from '../docs/writeMarkdown';
import { askPieces, documentOf, type Piece } from './pieces';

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
	await askPieces('/x', {}, new AbortController().signal, (p) => seen.push(p));
	return seen;
};

describe('an answer', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('is read however its lines are cut', async () => {
		answers(['{"text":"It ', 'leaks"}\n\n{"te', 'xt":"."}\n{"end":true}\n']);
		expect(await ask()).toEqual([{ text: 'It leaks' }, { text: '.' }]);
	});

	it('says what went wrong, before it and on the way', async () => {
		answers(['{"error":"unavailable","message":"Nobody there."}'], 503);
		await expect(ask()).rejects.toThrow('Nobody there.');
		answers(['{"text":"It"}\n{"error":"It went quiet."}\n']);
		await expect(ask()).rejects.toThrow('It went quiet.');
		answers(['{"text":"It"}\n']);
		await expect(ask()).rejects.toThrow('broke off');
	});

	it('becomes paragraphs and lists of a note, as plain words', () => {
		const md = writeMarkdown(documentOf('The *roof* leaks.\n\n- one <b>\n- two\nAnd more'));
		expect(md).toContain('\\*roof\\*');
		expect(md.match(/^- /gm)).toHaveLength(2);
		expect(md).toMatch(/^And more$/m);
		expect(md).not.toMatch(/[^\\]<b>/);
	});
});
