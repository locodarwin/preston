import { afterEach, describe, expect, it, vi } from 'vitest';
import { hear } from './hear';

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
const ask = () => hear('w', 'a', new AbortController().signal);

describe('what was said', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('is read however its lines are cut', async () => {
		answers(['{"text":"It ', 'leaks"}\n\n{"te', 'xt":"."}\n{"end":true}\n']);
		expect(await ask()).toBe('It leaks.');
	});

	it('says what went wrong, before it and on the way', async () => {
		answers(['{"error":"unavailable","message":"Nobody there."}'], 503);
		await expect(ask()).rejects.toThrow('Nobody there.');
		answers(['{"text":"It"}\n{"error":"It went quiet."}\n']);
		await expect(ask()).rejects.toThrow('It went quiet.');
		answers(['{"text":"It"}\n']);
		await expect(ask()).rejects.toThrow('broke off');
	});
});
