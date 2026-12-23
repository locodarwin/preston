// The worker's half of an import. It keeps what was picked, so that reading it
// another way sends only the choices over.
import type { DokuWikiOptions } from './dokuwiki';
import { isWhole, serve, tight, type Port, type Task } from './helper';
import { ImportError, openPicked, readPages, type Picked } from './index';

export type PickedFile = { path: string; bytes: Uint8Array | Blob };

const small = <T extends { bytes: Uint8Array }>(files: T[]): T[] =>
	files.map((f) => (isWhole(f.bytes) ? f : { ...f, bytes: tight(f.bytes) }));

export function answerImports(port: Port) {
	let picked: Picked | null = null;
	return serve(
		port,
		{
			async open(files: PickedFile[]) {
				picked = null;
				picked = await openPicked(files);
				return picked.kind;
			},
			async pages(options: DokuWikiOptions, { signal, onProgress }: Task) {
				if (!picked) throw new ImportError('No files were chosen.');
				const out = await readPages(picked, { ...options, signal, onProgress });
				return { ...out, files: small(out.files) };
			}
		},
		(err): err is ImportError => err instanceof ImportError
	);
}
