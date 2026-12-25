// What was said in a recording, as the server answers it: a line of JSON for each piece. It can
// take as long as the recording is, and empty lines meanwhile keep the connection.
import { ApiError, type Schemas } from '../api/client';

type Piece = Schemas['AskingPiece'];

const STOPPED = 'The answer broke off. Try again.';

/** The text of a recording that is a file of a note, or an ApiError with what went wrong. */
export async function hear(ws: string, attachmentId: string, signal: AbortSignal): Promise<string> {
	let response: Response;
	try {
		response = await fetch(`/api/v1/notebooks/${ws}/attachments/${attachmentId}/words`, {
			method: 'POST',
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
	let text = '';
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
				if (piece.end) return text;
				text += piece.text ?? '';
			}
		}
	} catch (err) {
		if (signal.aborted || err instanceof ApiError) throw err;
		throw new ApiError('network', STOPPED, 0);
	}
	throw new ApiError('network', STOPPED, 0);
}
