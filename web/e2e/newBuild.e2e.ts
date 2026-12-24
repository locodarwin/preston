// The app is open while its server gets one new build after another. Pages opened just then
// come, the open one is told, and with no connection the newest build opens.
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { OwnServer } from './ownServer';
import { expect, test, type Page } from './test';

const ROUNDS = 12;

/** The server as it is, but for what names its build: another each time `build` is counted up. */
async function builds(server: OwnServer) {
	const made = { build: 0, url: '', close: () => {} };
	const front = createServer((q, r) => {
		const headers = { ...q.headers, 'accept-encoding': 'identity' };
		const to = { port: server.port, path: q.url, method: q.method, headers };
		const asked = request(to, (a) => {
			const type = a.headers['content-type'] ?? '';
			const isNamed = q.url === '/service-worker.js' || q.url === '/_app/version.json';
			if (!isNamed && !type.startsWith('text/html')) {
				r.writeHead(a.statusCode!, a.headers);
				return void a.pipe(r);
			}
			let text = '';
			a.setEncoding('utf8').on('data', (part) => (text += part));
			a.on('end', () => {
				const { build } = made;
				if (isNamed) text = text.replace(/\b1\d{12}\b/g, (v) => String(+v + build));
				else text = text.replace('<head>', `<head><meta name="build" content="${build}">`);
				r.writeHead(a.statusCode!, { 'content-type': type, 'cache-control': 'no-cache' }).end(text);
			});
		});
		asked.on('error', () => r.destroy());
		q.pipe(asked);
	});
	await new Promise<void>((ok) => front.listen(0, '127.0.0.1', ok));
	made.url = `http://localhost:${(front.address() as AddressInfo).port}`;
	made.close = () => {
		front.close();
		front.closeAllConnections();
	};
	return made;
}
const buildOf = (page: Page) => page.locator('meta[name="build"]').getAttribute('content');
const signIn = (page: Page) => page.getByRole('heading', { name: 'Sign in' });

test('pages opened while one new build follows another come, and offline the newest does', async ({
	browser,
	isMobile
}) => {
	test.skip(isMobile, 'the worker is the same at every size');
	test.slow();
	const info = test.info();
	const server = await OwnServer.start(`${info.project.name}-${info.testId}`, 'localhost');
	const made = await builds(server);
	const context = await browser.newContext({ baseURL: made.url });
	try {
		const open = await context.newPage();
		await open.goto('/login');
		await open.evaluate(() => navigator.serviceWorker.ready.then(() => {}));
		await open.reload();
		await expect(signIn(open)).toBeVisible();
		const toast = open.locator('.toast').filter({ hasText: 'A new version of Preston is ready.' });
		await expect(toast).toHaveCount(0);
		// An app at work, which keeps its worker busy.
		await open.evaluate(() => {
			setInterval(() => void fetch('/favicon.svg').catch(() => {}), 4);
		});
		const next = await context.newPage();
		for (let n = 1; n <= ROUNDS; n++) {
			made.build = n;
			await open.evaluate(async () => {
				const all = (await navigator.serviceWorker.getRegistration())!;
				await all.update();
				const { installing } = all;
				if (installing)
					await new Promise((ok) => installing.addEventListener('statechange', ok, { once: true }));
			});
			await next.waitForTimeout(n * 40);
			await next.goto('/login', { waitUntil: 'commit', timeout: 10_000 });
			await expect(signIn(next)).toBeVisible();
		}
		await open.evaluate(() => window.dispatchEvent(new Event('focus')));
		await expect(toast).toBeVisible();

		// The first build's worker is still in charge, and what opens is the last one.
		await context.setOffline(true);
		await next.goto('/login');
		await expect(signIn(next)).toBeVisible();
		expect(await buildOf(next)).toBe(String(ROUNDS));
		const kept = () =>
			next.evaluate(async () =>
				(await caches.keys()).filter((k) => /\d/.test(k)).map((k) => Number(k.slice(-13)))
			);
		// What the open page may still need, the build before the last, and the last.
		const had = await kept();
		const first = had[0]!;
		expect(had).toEqual([first, first + ROUNDS - 1, first + ROUNDS]);

		// All of them closed, the last one's worker takes over, and lets go of what was before.
		await open.close();
		await next.goto('about:blank');
		await next.waitForTimeout(3000);
		await next.goto('/login');
		await expect(signIn(next)).toBeVisible();
		expect(await buildOf(next)).toBe(String(ROUNDS));
		await expect.poll(kept).toEqual([first + ROUNDS]);
	} finally {
		await context.close();
		made.close();
		await server.end();
	}
});
