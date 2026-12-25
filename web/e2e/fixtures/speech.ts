// A stand-in server that turns speech into text, on a port of this computer, with the common
// transcriptions API. It hears what the test says in any sound.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface Speech {
	/** Where its API begins. */
	address: string;
	/** The name of each sound it was sent, and whether there was something in it. */
	sent: string[];
	/** What it hears. */
	reply: () => string;
	/** How long it takes, in ms. */
	pause: number;
	close(): Promise<void>;
}

export async function standInSpeech(): Promise<Speech> {
	const speech: Speech = {
		address: '',
		sent: [],
		reply: () => 'ready',
		pause: 0,
		close: () => new Promise((done) => (server.closeAllConnections(), server.close(() => done())))
	};
	const server = createServer(async (req, res) => {
		const chunks: Buffer[] = [];
		for await (const chunk of req) chunks.push(chunk as Buffer);
		if (!req.url?.endsWith('/audio/transcriptions')) return void res.writeHead(404).end();
		const form = await new Response(Buffer.concat(chunks), {
			headers: { 'Content-Type': req.headers['content-type']! }
		}).formData();
		const file = form.get('file') as File;
		speech.sent.push(`${file.name} ${file.size > 1000 ? 'with sound' : 'short'}`);
		await new Promise((ok) => setTimeout(ok, speech.pause));
		res.writeHead(200, { 'Content-Type': 'application/json' });
		res.end(JSON.stringify({ text: speech.reply() }));
	});
	await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
	speech.address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
	return speech;
}
