// A stand-in language model on a port of this computer, with the common chat completions and
// embeddings API. What a text means, to it, is which of a few groups of words it has words
// of. It answers what the test says, a few letters at a time, and hears that in any sound.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface Model {
	/** Where its API begins. */
	address: string;
	/** Everything it was sent. */
	sent: string[];
	/** What it answers, from what it was sent. */
	reply: (asked: string) => string;
	/** How long it takes from one piece of an answer to the next, in ms. */
	pause: number;
	close(): Promise<void>;
}

const GROUPS = [
	['car', 'vehicle', 'engine', 'garage', 'brakes', 'tires'],
	['soup', 'cook', 'onions', 'oven', 'dinner'],
	['roof', 'leak', 'gutter', 'shingles']
];
const meaning = (text: string) => {
	const words = text.toLowerCase().split(/[^a-z]+/);
	return [...GROUPS.map((g) => words.filter((w) => g.includes(w)).length), 0.1];
};

export async function standInModel(): Promise<Model> {
	const model: Model = {
		address: '',
		sent: [],
		reply: () => 'ready',
		pause: 0,
		close: () => new Promise((done) => (server.closeAllConnections(), server.close(() => done())))
	};
	const server = createServer(async (req, res) => {
		if (req.url?.endsWith('/audio/transcriptions')) {
			const chunks: Buffer[] = [];
			for await (const chunk of req) chunks.push(chunk as Buffer);
			const form = await new Response(Buffer.concat(chunks), {
				headers: { 'Content-Type': req.headers['content-type']! }
			}).formData();
			const file = form.get('file') as File;
			model.sent.push(`${file.name} ${file.size > 1000 ? 'with sound' : 'short'}`);
			await new Promise((ok) => setTimeout(ok, model.pause));
			res.writeHead(200, { 'Content-Type': 'application/json' });
			return void res.end(JSON.stringify({ text: model.reply(file.name) }));
		}
		let raw = '';
		for await (const chunk of req) raw += chunk;
		const body = JSON.parse(raw) as { input?: string[]; messages?: { content: string }[] };
		if (req.url?.endsWith('/embeddings')) {
			model.sent.push(...body.input!);
			res.writeHead(200, { 'Content-Type': 'application/json' });
			const data = body.input!.map((text, index) => ({ index, embedding: meaning(text) }));
			return void res.end(JSON.stringify({ data }));
		}
		const asked = body.messages!.map((m) => m.content).join('\n');
		model.sent.push(asked);
		res.writeHead(200, { 'Content-Type': 'text/event-stream' });
		for (const content of model.reply(asked).match(/[^]{1,4}/g) ?? []) {
			if (res.destroyed) return;
			res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
			if (model.pause) await new Promise((ok) => setTimeout(ok, model.pause));
		}
		res.end('data: [DONE]\n\n');
	});
	await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
	model.address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
	return model;
}
