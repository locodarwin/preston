// What making a file of notes goes by: its page, which draws what a worker can't, and how far
// along it is.
import type { JSONContent } from '@tiptap/core';
import type { Task } from '../import/helper';

export class ExportError extends Error {}

export interface Picture {
	/** One that Word can show, with its size as it shows. */
	mime: 'image/png' | 'image/jpeg' | 'image/gif';
	bytes: Uint8Array;
	width: number;
	height: number;
}

/** What only the page can do. Null where it can't. */
export type Question =
	| { ask: 'markdown'; source: string }
	| { ask: 'diagram'; source: string }
	| { ask: 'picture'; bytes: Uint8Array };
export interface Answers {
	markdown: JSONContent;
	diagram: string;
	picture: Picture;
}

export class Job {
	constructor(private task: Pick<Task, 'signal' | 'onProgress' | 'ask'>) {}

	ask<Q extends Question>(question: Q): Promise<Answers[Q['ask']] | null> {
		return this.task.ask(question) as Promise<Answers[Q['ask']] | null>;
	}

	step(done: number) {
		this.task.signal.throwIfAborted();
		this.task.onProgress(done);
	}

	async markdown(source: string): Promise<JSONContent> {
		const doc = await this.ask({ ask: 'markdown', source });
		// As it is written, where it can't be read.
		return (
			doc ?? {
				type: 'doc',
				content: [{ type: 'codeBlock', content: source ? [{ type: 'text', text: source }] : [] }]
			}
		);
	}
}

export interface Made {
	/** What the file is called. */
	name: string;
	mime: string;
	bytes: Uint8Array;
}
