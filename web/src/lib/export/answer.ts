// The worker's half of an export: the book comes without its pictures, which
// it asks the page for as it meets them.
import type { Book, BookFile } from '../book/types';
import { isWhole, serve, type Port, type Task } from './helper';
import { exportBook, ExportError, type ExportFormat, type ExportOptions } from './index';

export interface Order {
	book: Omit<Book, 'image'>;
	format: ExportFormat;
	options: Omit<ExportOptions[ExportFormat], 'signal' | 'onProgress'>;
}

export const answerExports = (port: Port) =>
	serve(
		port,
		{
			async export({ book, format, options }: Order, { signal, onProgress, ask, handOver }: Task) {
				const image = async (src: string) => (await ask(src)) as BookFile | null;
				const result = await exportBook({ ...book, image }, format, {
					...options,
					signal,
					onProgress
				} as ExportOptions[typeof format]);
				if (isWhole(result.bytes)) handOver(result.bytes.buffer);
				return result;
			}
		},
		(err): err is ExportError => err instanceof ExportError
	);
