// The worker's half of making a file (run.ts).
import { serve, tight, type Port, type Task } from '../import/helper';
import { makeFile, type Format } from './files';
import { ExportError, Job } from './job';

export const answerExports = (port: Port) =>
	serve(
		port,
		{
			async make({ zip, format }: { zip: Uint8Array; format: Format }, task: Task) {
				const made = await makeFile(zip, format, new Job(task));
				const bytes = tight(made.bytes);
				task.handOver(bytes.buffer);
				return { ...made, bytes };
			}
		},
		(err): err is ExportError => err instanceof ExportError
	);
