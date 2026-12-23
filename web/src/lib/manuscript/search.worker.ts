// Runs the patterns people write themselves, away from the page: one that
// never finishes ((a+)+$ on a long line) is stopped by ending the worker, and
// typing goes on meanwhile.
import { run, type Job } from './search';

self.onmessage = (e: MessageEvent<Job>) => self.postMessage(run(e.data));
