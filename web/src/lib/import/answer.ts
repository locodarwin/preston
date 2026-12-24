// The worker's half of an import.
import { serve, type Port, type Task } from './helper';
import { convert, ImportError, openPicked } from './index';

export type PickedFile = { path: string; bytes: Uint8Array | Blob };

export const answerImports = (port: Port) =>
	serve(
		port,
		{
			convert: async (files: PickedFile[], { signal, onProgress }: Task) =>
				convert(await openPicked(files), { signal, onProgress })
		},
		(err): err is ImportError => err instanceof ImportError
	);
