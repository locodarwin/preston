// The worker that Word and Excel files are read in (preview.ts). Built as one file: see
// ../import/worker.ts.
import type { Port } from '../import/helper';
import { answerPreviews } from './answer';

answerPreviews(self as unknown as Port);
