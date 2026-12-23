// The worker exports run in (run.ts). It has to be built as one file, as Vite does
// unless told otherwise (worker.format): split into modules, it stops for ever
// in Safari's engine when it loads one that shares code with it.
import { answerExports } from './answer';
import type { Port } from './helper';

answerExports(self as unknown as Port);
