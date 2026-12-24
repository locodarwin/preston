// The worker exports are made in (run.ts), one file as import/worker.ts is.
import type { Port } from '../import/helper';
import { answerExports } from './answer';

answerExports(self as unknown as Port);
