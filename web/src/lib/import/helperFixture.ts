// A worker for specs: the real worker's half behind a port that copies what
// passes through it, as a browser's does. Only specs import this.
import type { Port } from './helper';

export interface FakeWorker extends Worker {
	ended: boolean;
	/** Everything the page sent. */
	heard: { say: string; name?: string }[];
}

export function fakeWorker(answer: (port: Port) => unknown): FakeWorker {
	const inside: Port = {
		onmessage: null,
		postMessage(message, transfer) {
			const data = structuredClone(message, { transfer });
			setTimeout(() => {
				if (!worker.ended) worker.onmessage?.({ data } as MessageEvent);
			});
		}
	};
	const worker = {
		ended: false,
		heard: [],
		onmessage: null,
		onerror: null,
		postMessage(message: never) {
			const data = structuredClone(message);
			worker.heard.push(data);
			setTimeout(() => {
				if (!worker.ended) inside.onmessage?.({ data } as unknown as MessageEvent);
			});
		},
		terminate() {
			worker.ended = true;
		}
	} as unknown as FakeWorker;
	answer(inside);
	return worker;
}

/** One whose script the browser will not load. */
export function brokenWorker(): Worker {
	const worker = { terminate() {}, postMessage() {} } as unknown as Worker;
	setTimeout(() => worker.onerror?.({ message: '' } as ErrorEvent));
	return worker;
}
