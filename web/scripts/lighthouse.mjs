// Lighthouse CI for the first-load budgets: the
// sign-in page, the signed-in notebook and a subnotebook, audited as a mid-range
// phone on 4G (Lighthouse's mobile preset: a Moto G class screen, its CPU
// slowed four times, the network simulated). It starts bin/preston on a
// made-up notebook of its own, signs in, runs Lighthouse CI (fetched
// with npx, pinned, so its many dependencies stay out of the lockfile),
// checks the assertions in lighthouserc.json and keeps the reports in
// tmp/lighthouse/reports.
//
// The script budget, 200 KB, counts what a page needs before it draws:
// the scripts asked for before preston:ready (on the sign-in page, before its
// largest paint), read from each run's network requests and held here, as
// make budgets-size holds each route's first load. Once a page is idle the
// app fetches the command palette, the dialogs and the notification
// panel, so their first use is instant; Lighthouse counts those
// too, so its own script check in lighthouserc.json is only a guard on the
// whole, at 300 KB.
//
//   make build && node scripts/lighthouse.mjs      (or make lighthouse)
//
// Chrome is Playwright's Chromium unless CHROME_PATH names another.
//
// Preston is measured behind Caddy, as a deployment serves it: HTTPS and
// HTTP/2, which loads every script over one connection. Served straight
// from the binary, over HTTP/1.1, Chrome opens six connections and
// queues the rest, which costs a phone on slow 4G about half a second
// that no deployment pays. Caddy runs in podman or docker, with a
// certificate of its own that Chrome is told to accept; with neither, or
// with LIGHTHOUSE_PROXY=node, a small proxy of our own does the same
// (scripts/h2-proxy.mjs). With LIGHTHOUSE_DIRECT=1 the binary is measured on
// its own, as it is on a home network with nothing in front of it.

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { fill } from './fill.mjs';

const LHCI = '@lhci/cli@0.15.1';
/** The script a page may need before it draws, in bytes (sent, compressed). */
const FIRST_LOAD_BUDGET = 200 * 1024;
const PORT = 4275;
const PROXY_PORT = 4276;
const DIRECT = `http://127.0.0.1:${PORT}`;
const proxied = !process.env.LIGHTHOUSE_DIRECT;
const runtime =
	proxied && process.env.LIGHTHOUSE_PROXY !== 'node'
		? ['podman', 'docker'].find(
				(c) => spawnSync(c, ['--version'], { stdio: 'ignore' }).status === 0
			)
		: undefined;
const BASE = proxied ? `https://localhost:${PROXY_PORT}` : `http://localhost:${PORT}`;
const web = new URL('..', import.meta.url).pathname;
const root = join(web, '..');
const preston = join(root, 'bin/preston');
const tmp = join(root, 'tmp/lighthouse');
const data = join(tmp, 'data');
const LOG = join(tmp, 'server.log');
const flags = [
	'--data-dir',
	data,
	'--base-url',
	BASE,
	'--log-format',
	'text',
	'--log-level',
	'warn'
];

if (!existsSync(preston)) {
	console.error('No bin/preston; run make build first.');
	process.exit(1);
}
rmSync(tmp, { recursive: true, force: true });
mkdirSync(tmp, { recursive: true });

const log = openSync(LOG, 'w');
const server = spawn(preston, ['serve', '--listen', `127.0.0.1:${PORT}`, ...flags], {
	stdio: ['ignore', log, log]
});
const CADDY = 'preston-lighthouse-caddy';
if (runtime) {
	spawnSync(runtime, ['rm', '-f', CADDY], { stdio: 'ignore' });
	// prettier-ignore
	const run = spawnSync(runtime, [
		'run', '-d', '--rm', '--name', CADDY, '--network', 'host', 'docker.io/library/caddy:2-alpine',
		'caddy', 'reverse-proxy', '--from', BASE, '--to', `127.0.0.1:${PORT}`,
		'--internal-certs', '--disable-redirects'
	], { stdio: ['ignore', 'ignore', 'inherit'] });
	if (run.status !== 0) {
		console.error(`Could not start Caddy with ${runtime}.`);
		server.kill();
		process.exit(1);
	}
}
const proxy =
	proxied && !runtime
		? spawn(
				process.execPath,
				[join(web, 'scripts/h2-proxy.mjs'), String(PROXY_PORT), String(PORT), tmp],
				{ stdio: ['ignore', 'ignore', 'inherit'] }
			)
		: undefined;
const stop = () => {
	server.kill();
	proxy?.kill();
	if (runtime) spawnSync(runtime, ['rm', '-f', CADDY], { stdio: 'ignore' });
};
process.on('exit', stop);
console.log(
	`Measuring ${BASE}, ${runtime ? `Caddy in ${runtime}` : proxied ? 'a proxy of our own' : 'no proxy'}`
);

// Whether the proxy answers yet; curl, since fetch will not take its certificate.
const proxyUp = () =>
	spawnSync('curl', ['-skf', '-o', '/dev/null', `${BASE}/healthz`], { stdio: 'ignore' }).status ===
	0;

let status = 1;
try {
	for (let i = 0; ; i++) {
		try {
			if ((await fetch(`${DIRECT}/healthz`)).ok && (!proxied || proxyUp())) break;
		} catch {
			// not up yet
		}
		if (i > 100) throw new Error('the server did not start');
		await new Promise((r) => setTimeout(r, 100));
	}

	// A notebook of the size a person keeps: first loads, not the first sync of
	// 5,000 notes, which has a budget (and a test) of its own.
	// The proxy's certificate is one only this run knows.
	const ws = fill(BASE, LOG, 480, proxied ? { NODE_TLS_REJECT_UNAUTHORIZED: '0' } : {});

	// Signed in through a one-time link; Lighthouse sends the cookie.
	const link = execFileSync(preston, ['user', 'login-link', 'perf@example.com', ...flags], {
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'ignore']
	}).trim();
	const res = await fetch(`${DIRECT}/api/v1/auth/magic-link/verify`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', Origin: BASE },
		body: JSON.stringify({ token: new URL(link).searchParams.get('token') })
	});
	const session = res.headers
		.getSetCookie()
		.map((c) => c.split(';')[0])
		.find((c) => c.startsWith('preston_session='));
	if (!res.ok || !session) throw new Error(`sign-in failed: ${res.status}`);
	const subnotebooks = await fetch(`${DIRECT}/api/v1/notebooks/${ws}/subnotebooks`, {
		headers: { Cookie: session }
	});
	const subnotebook = (await subnotebooks.json()).items[0].id;

	const chromePath = process.env.CHROME_PATH || chromium.executablePath();
	const base = JSON.parse(readFileSync(join(web, 'lighthouserc.json'), 'utf8'));
	const collect = (name, urls, extraHeaders, additive = false) => {
		const rc = structuredClone(base);
		rc.ci.collect = {
			...rc.ci.collect,
			url: urls,
			chromePath,
			settings: {
				...rc.ci.collect.settings,
				...(proxied
					? { chromeFlags: `${rc.ci.collect.settings.chromeFlags} --ignore-certificate-errors` }
					: {}),
				...(extraHeaders ? { extraHeaders } : {})
			}
		};
		const file = join(tmp, `${name}.json`);
		writeFileSync(file, JSON.stringify(rc));
		return lhci(['collect', `--config=${file}`, ...(additive ? ['--additive'] : [])]);
	};
	const lhci = (args) =>
		spawnSync('npx', ['--yes', '-p', LHCI, 'lhci', ...args], { cwd: tmp, stdio: 'inherit' }).status;

	// The sign-in page signed out; the app's pages signed in, in the
	// filled notebook (?ws= switches to it, as links from emails do).
	if (collect('signed-out', [`${BASE}/login`]) !== 0) throw new Error('lighthouse failed');
	const signedIn = [`${BASE}/?ws=${ws}`, `${BASE}/subnotebooks/${subnotebook}?ws=${ws}`];
	if (collect('signed-in', signedIn, { Cookie: session }, true) !== 0)
		throw new Error('lighthouse failed');

	// What the runs measured, beside the assertions' verdict, and the
	// first load's scripts by page, for the script budget.
	const dir = join(tmp, '.lighthouseci');
	const firstLoads = new Map();
	for (const f of readdirSync(dir).filter((f) => f.startsWith('lhr-') && f.endsWith('.json'))) {
		const lhr = JSON.parse(readFileSync(join(dir, f), 'utf8'));
		const a = lhr.audits;
		const ms = (id) => Math.round(a[id]?.numericValue ?? NaN);
		const script = a['resource-summary']?.details?.items?.find((i) => i.resourceType === 'script');
		const ready = a['user-timings']?.details?.items?.find((i) => i.name === 'preston:ready');
		// Unthrottled times, as the run observed them, like preston:ready's.
		const drawn =
			ready?.startTime ?? a.metrics?.details?.items?.[0]?.observedLargestContentfulPaint;
		const first = (a['network-requests']?.details?.items ?? [])
			.filter(
				(r) => r.resourceType === 'Script' && drawn !== undefined && r.networkRequestTime <= drawn
			)
			.reduce((n, r) => n + (r.transferSize ?? 0), 0);
		const page = new URL(lhr.finalDisplayedUrl).pathname;
		firstLoads.set(page, [...(firstLoads.get(page) ?? []), first]);
		console.log(
			`${page.padEnd(48)} FCP ${ms('first-contentful-paint')} ms, LCP ${ms('largest-contentful-paint')} ms, TBT ${ms('total-blocking-time')} ms, CLS ${a['cumulative-layout-shift']?.numericValue?.toFixed(3)}, script ${(first / 1024).toFixed(0)} KB first, ${((script?.transferSize ?? 0) / 1024).toFixed(0)} KB in all${ready ? `, preston:ready ${Math.round(ready.startTime)} ms unthrottled` : ''}`
		);
	}

	status = lhci(['assert', `--config=${join(web, 'lighthouserc.json')}`]);
	for (const [page, sizes] of firstLoads) {
		const median = sizes.sort((x, y) => x - y)[Math.floor(sizes.length / 2)];
		if (median > FIRST_LOAD_BUDGET) {
			console.error(
				`${page}: ${(median / 1024).toFixed(0)} KB of script before the page draws, budget ${FIRST_LOAD_BUDGET / 1024} KB`
			);
			status = 1;
		}
	}
	lhci(['upload', '--target=filesystem', `--outputDir=${join(tmp, 'reports')}`]);
} catch (err) {
	console.error(err instanceof Error ? err.message : err);
} finally {
	stop();
}
process.exit(status);
