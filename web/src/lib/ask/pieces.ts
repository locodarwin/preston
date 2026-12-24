// An answer of the language model as the server sends it on: a line of JSON for each piece.
import type { JSONContent } from '@tiptap/core';
import { ApiError, type Schemas } from '../api/client';
import { noteHref } from '../notes';

export type Piece = Schemas['AskingPiece'];
export type Source = NonNullable<Piece['source']>;
export type End = NonNullable<Piece['end']>;

const STOPPED = 'The answer broke off. Try again.';

/**
 * Asks, and hands over each piece as it comes. Gives the last one, or throws an ApiError with
 * what went wrong, also on the way.
 */
export async function askPieces(
	path: string,
	body: unknown,
	signal: AbortSignal,
	see: (piece: Piece) => void
): Promise<End> {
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
				if (piece.end) return piece.end;
				see(piece);
			}
		}
	} catch (err) {
		if (signal.aborted || err instanceof ApiError) throw err;
		throw new ApiError('network', STOPPED, 0);
	}
	throw new ApiError('network', STOPPED, 0);
}

/** A stretch of an answer as it is shown: words, or a source by its place in the list. */
export type Bit = { text: string } | { source: Source; number: number };

/** The pieces with those that belong together as one, and the sources numbered as they come. */
export function bitsOf(pieces: Piece[]): { bits: Bit[]; sources: Source[] } {
	const bits: Bit[] = [];
	const sources: Source[] = [];
	const numbers = new Map<string, number>();
	for (const { text, source } of pieces) {
		const last = bits.at(-1);
		if (text !== undefined) {
			if (last && 'text' in last) last.text += text;
			else bits.push({ text });
		} else if (source) {
			const key = `${source.noteId} ${source.paragraph}`;
			let number = numbers.get(key);
			if (!number) {
				number = sources.push(source);
				numbers.set(key, number);
			}
			// The same twice in a row is said once.
			if (!(last && 'source' in last && last.number === number)) bits.push({ source, number });
		}
	}
	return { bits, sources };
}

export const sourceHref = (s: Source): string =>
	noteHref({ id: s.noteId }) + (s.paragraph ? `#p=${s.paragraph}` : '');

/** An answer as a document: paragraphs and lists of words, and the sources as links by name. */
export function documentOf(bits: Bit[]): JSONContent {
	const lines: JSONContent[][] = [[]];
	for (const bit of bits) {
		if ('text' in bit) {
			for (const [i, text] of bit.text.split('\n').entries()) {
				if (i) lines.push([]);
				if (text) lines.at(-1)!.push({ type: 'text', text });
			}
			continue;
		}
		const link = { type: 'link', attrs: { href: sourceHref(bit.source) } };
		lines
			.at(-1)!
			.push(
				{ type: 'text', text: ' (' },
				{ type: 'text', text: bit.source.name || 'Untitled', marks: [link] },
				{ type: 'text', text: ')' }
			);
	}
	const content: JSONContent[] = [];
	for (const line of lines) {
		const first = line[0];
		if (!first) continue;
		const item = /^\s*- (.*)$/s.exec(first.text ?? '');
		if (!item) {
			content.push({ type: 'paragraph', content: line });
			continue;
		}
		const inside = [...(item[1] ? [{ ...first, text: item[1] }] : []), ...line.slice(1)];
		const paragraph = { type: 'paragraph', ...(inside.length ? { content: inside } : {}) };
		let list = content.at(-1);
		if (list?.type !== 'bulletList') content.push((list = { type: 'bulletList', content: [] }));
		list.content!.push({ type: 'listItem', content: [paragraph] });
	}
	return { type: 'doc', content };
}

/** An answer as plain text, to copy. */
export const plainOf = (bits: Bit[]): string =>
	bits
		.map((b) => ('text' in b ? b.text : ` (${b.source.name || 'Untitled'})`))
		.join('')
		.trim();
