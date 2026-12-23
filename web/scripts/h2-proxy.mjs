// A stand-in for the reverse proxy a deployment has, for measuring on a machine
// with no containers: HTTPS and HTTP/2 in front of Preston, with a certificate
// made for the run. Not for serving anybody.
//
//   node scripts/h2-proxy.mjs <port> <port of Preston> <folder for the certificate>

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { createSecureServer } from 'node:http2';
import { join } from 'node:path';

const [port, to, dir] = process.argv.slice(2);
const key = join(dir, 'proxy.key');
const cert = join(dir, 'proxy.crt');
// prettier-ignore
execFileSync('openssl', [
	'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
	'-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=localhost',
	'-addext', 'subjectAltName=DNS:localhost'
], { stdio: 'ignore' });

/** What HTTP/2 has no place for. */
const HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'http2-settings']);
const plain = (headers) =>
	Object.fromEntries(
		Object.entries(headers).filter(([name]) => !name.startsWith(':') && !HOP.has(name))
	);

const server = createSecureServer(
	{ key: readFileSync(key), cert: readFileSync(cert), allowHTTP1: true },
	(req, res) => {
		const headers = {
			...plain(req.headers),
			host: req.headers[':authority'] ?? req.headers.host,
			'x-forwarded-proto': 'https'
		};
		const up = request({ host: '127.0.0.1', port: to, method: req.method, path: req.url, headers });
		up.on('response', (answer) => {
			res.writeHead(answer.statusCode ?? 502, plain(answer.headers));
			answer.pipe(res);
		});
		up.on('error', () => {
			if (!res.headersSent) res.writeHead(502);
			res.end();
		});
		req.pipe(up);
	}
);
// The sync socket comes over HTTP/1.1, and passes as it is.
server.on('upgrade', (req, socket, head) => {
	const up = request({
		host: '127.0.0.1',
		port: to,
		path: req.url,
		headers: { ...req.headers, 'x-forwarded-proto': 'https' }
	});
	up.on('upgrade', (answer, other, first) => {
		const lines = Object.entries(answer.headers).map(([name, value]) => `${name}: ${value}`);
		socket.write(`HTTP/1.1 101 Switching Protocols\r\n${lines.join('\r\n')}\r\n\r\n`);
		if (first.length) socket.write(first);
		if (head.length) other.write(head);
		other.pipe(socket).pipe(other);
		other.on('error', () => socket.destroy());
		socket.on('error', () => other.destroy());
	});
	up.on('response', () => socket.destroy());
	up.on('error', () => socket.destroy());
	up.end();
});
server.listen(Number(port), '127.0.0.1');
