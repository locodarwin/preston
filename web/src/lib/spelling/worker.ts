// The spelling worker: dictionaries are read and words checked here, away from
// the page, so typing never waits for them.

import { answer, type Port } from './messages.js';

answer(self as unknown as Port);
