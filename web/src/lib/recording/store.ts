// A voice note on this device while it is recorded: a piece every few seconds, so that a
// page that closes, or a browser that crashes, loses no more than the last of them. Once it
// is over, here or at the next start (left.ts), it is one of the files that wait to be sent.
import { local, type Piece, type Recording } from '../sync/db';
import { keepSound, sendPictures } from '../sync/pictures';
import { plainKind, withLength } from './sound';

/** The lock that a recording's window holds for as long as it has it. */
export const lockOf = (id: string) => `preston-recording/${id}`;

/** Begins one. */
export const begin = (r: Recording): Promise<unknown> => local.recordings.put(r);

/** Puts the next few seconds of one on the device. */
export const add = (piece: Piece): Promise<unknown> => local.pieces.put(piece);

/** Lets go of one, and of all that was recorded. */
export async function drop(id: string): Promise<void> {
	await local.transaction('rw', local.recordings, local.pieces, async () => {
		await local.recordings.delete(id);
		await local.pieces.where('of').equals(id).delete();
	});
}

/** The pieces of one as one file, or null when there are none. */
export function whole(r: Recording, pieces: Piece[]): Blob | null {
	if (!pieces.length) return null;
	const mime = plainKind(r.mime);
	const all = [...pieces].sort((a, b) => a.n - b.n);
	const bytes = new Uint8Array(all.reduce((n, p) => n + p.bytes.byteLength, 0));
	let at = 0;
	for (const p of all) {
		bytes.set(new Uint8Array(p.bytes), at);
		at += p.bytes.byteLength;
	}
	const file = mime === 'audio/webm' ? withLength(bytes, all.at(-1)!.ms) : bytes;
	return new Blob([file as BlobPart], { type: mime });
}

/**
 * Makes one that is over a file of its note, which goes up as soon as it can. Done twice, it
 * is the same file. False when nothing of it was recorded.
 */
export async function finish(r: Recording, held?: Piece[]): Promise<boolean> {
	const file = whole(r, held ?? (await local.pieces.where('of').equals(r.id).toArray()));
	if (file) await keepSound({ ...r, mime: file.type }, file, r.id);
	await drop(r.id);
	if (file) void sendPictures('new reason');
	return !!file;
}
