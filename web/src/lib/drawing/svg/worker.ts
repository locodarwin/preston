// The worker that SVG files are read in (away.ts). It has to be built as one file, as Vite does
// unless told otherwise (worker.format): split into modules, it stops for ever in Safari's engine
// when it loads one that shares code with it.
import { answer, READY, type Ask } from './answer';

const port = self as unknown as {
	onmessage: ((e: MessageEvent<Ask>) => void) | null;
	postMessage(message: unknown): void;
};
port.onmessage = (e) => void answer(e.data).then((a) => port.postMessage(a));
port.postMessage(READY);
