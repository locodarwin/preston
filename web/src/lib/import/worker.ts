// The worker imports run in (run.ts). It has to be built as one file, as Vite does
// unless told otherwise (worker.format): split into modules, it stops for ever
// in Safari's engine when it loads one that shares code with it.
import type { Port } from '../export/helper';
import { answerImports } from './answer';

answerImports(self as unknown as Port);
