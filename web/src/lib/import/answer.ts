// The worker's half of an import. It keeps what was picked and the manuscript
// it read, so that cutting it another way sends only the choices over.
import { isWhole, serve, tight, type Port, type Task } from '../export/helper';
import type { DokuWikiOptions } from './dokuwiki';
import {
	ImportError,
	openPicked,
	readBook,
	readPages,
	splitManuscript,
	type Manuscript,
	type Picked,
	type SplitChoices
} from './index';

export type PickedFile = { path: string; bytes: Uint8Array | Blob };

const small = <T extends { bytes: Uint8Array }>(files: T[]): T[] =>
	files.map((f) => (isWhole(f.bytes) ? f : { ...f, bytes: tight(f.bytes) }));

export function answerImports(port: Port) {
	let picked: Picked | null = null;
	let manuscript: Manuscript | null = null;
	const chosen = () => {
		if (!picked) throw new ImportError('No files were chosen.');
		return picked;
	};
	return serve(
		port,
		{
			async open(files: PickedFile[]) {
				picked = manuscript = null;
				picked = await openPicked(files);
				return picked.kind;
			},
			async book(_: null, { signal, onProgress }: Task) {
				manuscript = null;
				const from = chosen();
				const { blocks, files, sections, ...about } = await readBook(from, {
					signal,
					onProgress
				});
				if (from !== picked) throw new ImportError('Other files were chosen meanwhile.');
				// The pictures go over once. Every way of cutting it has the same ones.
				manuscript = { ...about, blocks, sections, files: [] };
				return { about, files: small(files) };
			},
			split(choices: SplitChoices | undefined) {
				if (!manuscript) throw new ImportError('The files have not been read yet.');
				return splitManuscript(manuscript, choices);
			},
			async pages(options: DokuWikiOptions, { signal, onProgress }: Task) {
				const out = await readPages(chosen(), { ...options, signal, onProgress });
				return { ...out, files: small(out.files) };
			}
		},
		(err): err is ImportError => err instanceof ImportError
	);
}
