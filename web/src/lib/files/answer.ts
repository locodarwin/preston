// The worker's half of a preview: a file comes in, and only plain data goes back.
import { isWhole, serve, type Port, type Task } from '../import/helper';
import { OfficeError } from './office';
import { readWorkbook } from './sheets';
import { safeWord } from './word';

export const answerPreviews = (port: Port) =>
	serve(
		port,
		{
			async word(bytes: Uint8Array, { handOver }: Task) {
				const made = await safeWord(bytes);
				if (isWhole(made)) handOver(made.buffer);
				return made;
			},
			excel: (bytes: Uint8Array) => readWorkbook(bytes)
		},
		(err): err is OfficeError => err instanceof OfficeError
	);
