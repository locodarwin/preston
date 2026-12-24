// A worker for tests, where there are none: it answers in the same thread, or never does.
import { answer, READY, type Ask } from './answer';
import type { workers } from './away';

type Port = ReturnType<typeof workers.start>;

export const ended: string[] = [];
export const inPage =
	(does: 'answers' | 'hangs' | 'breaks' = 'answers') =>
	(): Port => {
		let isOver = false;
		const port: Port = {
			onmessage: null,
			onerror: null,
			postMessage(ask: Ask) {
				if (does === 'answers')
					void answer(ask).then((data) => {
						if (!isOver) port.onmessage?.(new MessageEvent('message', { data }));
					});
				else if (does === 'breaks')
					queueMicrotask(() => port.onerror?.(new Event('error') as ErrorEvent));
			},
			terminate() {
				isOver = true;
				ended.push(does);
			}
		};
		queueMicrotask(() => port.onmessage?.(new MessageEvent('message', { data: READY })));
		return port;
	};
