// What the language model says as the server sends it on: a line of JSON for each piece.
import type { JSONContent } from '@tiptap/core';
import { ApiError, type Schemas } from '../api/client';

export type Piece = Schemas['AskingPiece'];

const STOPPED = 'The answer broke off. Try again.';

/**
 * Asks, and hands over each piece as it comes. Done with the last one, it throws an ApiError
 * with what went wrong, also on the way.
 */
export async function askPieces(
	path: string,
	body: unknown,
	signal: AbortSignal,
	see: (piece: Piece) => void
): Promise<void> {
	let response: Response;
	try {
		response = await fetch(`/api/v1${path}`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: body === undefined ? undefined : JSON.stringify(body),
			signal
		});
	} catch (err) {
		if (signal.aborted) throw err;
		throw new ApiError('network', 'Preston could not reach the server. Check your connection.', 0);
	}
	if (!response.ok || !response.body) {
		const e = (await response.json().catch(() => ({}))) as Partial<Schemas['Error']>;
		throw new ApiError(
			e.error ?? `http_${response.status}`,
			e.message ?? `The server answered ${response.status}.`,
			response.status
		);
	}
	const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
	let rest = '';
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			const lines = (rest + value).split('\n');
			rest = lines.pop()!;
			for (const line of lines) {
				if (!line.trim()) continue;
				const piece = JSON.parse(line) as Piece;
				if (piece.error) throw new ApiError('unavailable', piece.error, 503);
				if (piece.end) return;
				see(piece);
			}
		}
	} catch (err) {
		if (signal.aborted || err instanceof ApiError) throw err;
		throw new ApiError('network', STOPPED, 0);
	}
	throw new ApiError('network', STOPPED, 0);
}

/** What was written as a document: paragraphs and lists of words. */
export function documentOf(text: string): JSONContent {
	const content: JSONContent[] = [];
	for (const line of text.split('\n')) {
		if (!line) continue;
		const item = /^\s*- (.*)$/.exec(line);
		const words = item ? item[1] : line;
		const paragraph = {
			type: 'paragraph',
			...(words ? { content: [{ type: 'text', text: words }] } : {})
		};
		if (!item) {
			content.push(paragraph);
			continue;
		}
		let list = content.at(-1);
		if (list?.type !== 'bulletList') content.push((list = { type: 'bulletList', content: [] }));
		list.content!.push({ type: 'listItem', content: [paragraph] });
	}
	return { type: 'doc', content };
}
