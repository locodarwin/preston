// Writes a zip whose bytes depend only on what goes in and the date given.
import JSZip from 'jszip';
import type { Job } from './job';

export interface ZipPart {
	path: string;
	data: string | Uint8Array;
	/** Kept as it is: already compressed, or read before anything is inflated. */
	stored?: boolean;
}

// A zip keeps years from 1980 to 2107.
const FIRST = Date.UTC(1980, 0, 1);
const LAST = Date.UTC(2107, 11, 31);

/** The parts as a zip, in the order given. The job's progress goes from `from` to 1. */
export async function writeZip(parts: ZipPart[], job: Job, from: number) {
	const zip = new JSZip();
	const date = new Date(Math.min(LAST, Math.max(FIRST, job.date.getTime())));
	for (const { path, data, stored } of parts)
		zip.file(path, data, {
			date,
			createFolders: false,
			compression: stored ? 'STORE' : 'DEFLATE'
		});
	const chunks: Uint8Array[] = [];
	let size = 0;
	await new Promise<void>((resolve, reject) => {
		const stream = zip.generateInternalStream({
			type: 'uint8array',
			platform: 'DOS',
			compressionOptions: { level: 6 }
		});
		stream
			.on('data', (chunk, meta) => {
				chunks.push(chunk);
				size += chunk.length;
				// Its pieces come with rests between them, so a cancel is seen here.
				job.step(from + ((1 - from) * meta.percent) / 100).catch((err) => {
					stream.pause();
					reject(err);
				});
			})
			.on('error', reject)
			.on('end', () => resolve())
			.resume();
	});
	const out = new Uint8Array(size);
	let at = 0;
	for (const chunk of chunks) {
		out.set(chunk, at);
		at += chunk.length;
	}
	return out;
}
