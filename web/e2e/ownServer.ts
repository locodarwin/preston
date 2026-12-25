// A server of a test's own, for what no other test may feel: stopping it, and
// restoring its database from a backup, as its host would.
import {
	chromium,
	expect,
	test,
	type Browser,
	type BrowserContext,
	type Page
} from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import {
	closeSync,
	copyFileSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { HOST } from '../playwright.config';
import { apiCall, atHome } from './helpers';
import { newestLinkIn, newLinkIn } from './mail';

const BIN = join(import.meta.dirname, '../../bin/preston');
const OWN = join(import.meta.dirname, '../../tmp/own');
const EMAIL = 'ada@example.com';

/** The ports the shared servers of a run leave alone (Makefile, test-e2e). */
const PORTS = [4277, 4377, 4287, 4387].flatMap((from, i) =>
	Array.from({ length: i < 2 ? 6 : 3 }, (_, n) => from + n)
);
const free = (port: number) =>
	new Promise<boolean>((done) => {
		const s = createServer();
		s.once('error', () => done(false));
		s.listen(port, '127.0.0.1', () => s.close(() => done(true)));
	});
/** Whether the process that took a port is still there. */
const held = (file: string) => {
	try {
		process.kill(Number(readFileSync(file, 'utf8')), 0);
		return true;
	} catch {
		return false;
	}
};

/**
 * Takes a port for as long as this test runs: it is kept while the server is
 * down, when another test would find it free. Gives the port and how to let go.
 */
async function takePort(): Promise<{ port: number; release: () => void }> {
	mkdirSync(join(OWN, 'ports'), { recursive: true });
	for (;;) {
		for (const port of PORTS) {
			const file = join(OWN, 'ports', String(port));
			try {
				writeFileSync(file, String(process.pid), { flag: 'wx' });
			} catch {
				// Left by a test that was cut short?
				if (!held(file)) rmSync(file, { force: true });
				continue;
			}
			const release = () => rmSync(file, { force: true });
			if (await free(port)) return { port, release };
			release();
		}
		await new Promise((ok) => setTimeout(ok, 250));
	}
}

export class OwnServer {
	#process: ChildProcess | null = null;
	#release: () => void = () => {};
	private constructor(
		readonly dir: string,
		readonly port: number,
		readonly host: string,
		readonly email: boolean
	) {}
	get url() {
		return `http://${this.host}:${this.port}`;
	}

	/** With a host, the browser has to be told where that is (--host-resolver-rules). */
	static async start(name: string, host = HOST, email = true): Promise<OwnServer> {
		const dir = join(OWN, name);
		rmSync(dir, { recursive: true, force: true });
		mkdirSync(join(dir, 'mail'), { recursive: true });
		const { port, release } = await takePort();
		const server = new OwnServer(dir, port, host, email);
		server.#release = release;
		await server.start();
		return server;
	}

	async start() {
		const log = openSync(join(this.dir, 'server.log'), 'a');
		const address = ['--listen', `127.0.0.1:${this.port}`, '--base-url', this.url];
		const more = ['--update-check', 'off', '--sign-in-rate', '1000', '--log-format', 'text'];
		const mail = this.email ? ['--smtp-url', `file://${this.dir}/mail`] : [];
		const made = spawn(BIN, ['serve', ...address, ...this.#data(), ...more, ...mail], {
			stdio: ['ignore', log, log]
		});
		this.#process = made;
		// A test that runs out of time never gets to end().
		const kill = () => void made.kill();
		process.once('exit', kill);
		made.once('exit', () => process.off('exit', kill));
		closeSync(log);
		await expect
			.poll(
				() =>
					fetch(`http://localhost:${this.port}/healthz`).then(
						(r) => r.ok,
						() => false
					),
				{ timeout: 20_000 }
			)
			.toBe(true);
	}
	/** Stops the server, as its host would. */
	async stop() {
		const running = this.#process;
		this.#process = null;
		if (!running || running.exitCode !== null) return;
		const ended = new Promise((done) => running.once('exit', done));
		running.kill('SIGTERM');
		await ended;
	}
	/** Stops for good, at the end of a test. */
	async end() {
		await this.stop();
		this.#release();
	}

	#data() {
		return ['--data-dir', join(this.dir, 'data')];
	}
	#run(...args: string[]): string {
		return execFileSync(BIN, [...args, ...this.#data()], {
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'pipe']
		});
	}

	#backups = 0;
	/** Backs up now, to a file that a later backup of the same day does not take the place of. */
	backup(): string {
		const files = () => {
			try {
				return readdirSync(join(this.dir, 'data/backups')).filter((f) => f.endsWith('.db'));
			} catch {
				return [];
			}
		};
		const had = files();
		// Of several in one second, a later one can be let go of at once in place of the one before.
		let made: string | undefined;
		while (!made) {
			this.#run('backup', 'now');
			made = files().find((f) => !had.includes(f));
		}
		mkdirSync(join(this.dir, 'kept'), { recursive: true });
		const kept = join(this.dir, 'kept', `${++this.#backups}-${made}`);
		copyFileSync(join(this.dir, 'data/backups', made), kept);
		return kept;
	}
	/** Stops, puts a backup back and starts again. */
	async restore(file: string) {
		await this.stop();
		this.#run('restore', file);
		await this.start();
	}

	/** Copies the database file, as someone does who backs up by hand. Only while it is stopped. */
	copyDatabase(): string {
		const to = join(this.dir, `by-hand-${++this.#backups}.db`);
		copyFileSync(join(this.dir, 'data/preston.db'), to);
		return to;
	}
	/** Puts such a copy back, with what SQLite keeps beside the file deleted. Only while it is stopped. */
	putDatabase(from: string) {
		for (const more of ['-wal', '-shm'])
			rmSync(join(this.dir, `data/preston.db${more}`), { force: true });
		copyFileSync(from, join(this.dir, 'data/preston.db'));
	}

	/** Makes the first account and signs it in. */
	async setUp(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
		const { context, page } = await this.#browser(browser);
		// It answers before it has written the link.
		const link = () =>
			readFileSync(join(this.dir, 'server.log'), 'utf8').match(
				/http:\/\/[\w.]+:\d+\/setup\?token=[\w-]+/
			)?.[0];
		await expect.poll(link).toBeTruthy();
		await page.goto(link()!);
		await page.getByLabel('Name').fill('Ada');
		await page.getByLabel('Email').fill(EMAIL);
		await page.getByRole('button', { name: 'Create account' }).click();
		// No passkeys without HTTPS, but on localhost.
		if (await page.evaluate(() => isSecureContext))
			await page.getByRole('button', { name: 'Skip for now' }).click();
		await atHome(page);
		return { context, page };
	}
	/** Signs the same person in on another device. */
	async secondDevice(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
		const made = await this.#browser(browser);
		await this.signIn(made.page);
		return made;
	}
	async signIn(page: Page, email = EMAIL) {
		await page.goto(this.#run('user', 'login-link', email, '--base-url', this.url).trim());
		await page.getByRole('button', { name: `Sign in to ${email}` }).click();
		await atHome(page);
	}
	/** Asks someone into a notebook by email, and gives the link in it. */
	async invite(from: Page, notebook: string, email: string, role = 'member'): Promise<string> {
		const dir = join(this.dir, 'mail');
		const before = newestLinkIn(dir, email);
		const sent = await apiCall(from, 'POST', `/notebooks/${notebook}/invites`, { email, role });
		expect(sent.status).toBe(201);
		return newLinkIn(dir, email, before);
	}
	/** Joins with such a link, on a device of their own unless one is given. */
	async join(browser: Browser, link: string, name: string, context?: BrowserContext) {
		const page = context ? await context.newPage() : (await this.#browser(browser)).page;
		await page.goto(link);
		await page.getByLabel('Your name').fill(name);
		await page.getByRole('button', { name: /^Join/ }).click();
		await atHome(page);
		return { context: page.context(), page };
	}
	async #browser(browser: Browser) {
		const context = await browser.newContext({
			baseURL: this.url,
			storageState: { cookies: [], origins: [] }
		});
		return { context, page: await context.newPage() };
	}
}

/**
 * Preston at an address of a home network over plain HTTP, in a browser of its own, which knows
 * where that is: no service worker, no locks and no passkeys. A test's own errors in the page
 * nobody caught are looked for there too.
 */
export async function overPlainHttp(
	run: (made: {
		server: OwnServer;
		browser: Browser;
		context: BrowserContext;
		page: Page;
	}) => Promise<void>,
	email = true
) {
	const info = test.info();
	const server = await OwnServer.start(
		`${info.project.name}-${info.testId}`,
		'preston.test',
		email
	);
	const args = ['--host-resolver-rules=MAP preston.test 127.0.0.1'];
	const browser = await chromium.launch({ args });
	try {
		const made = await server.setUp(browser);
		const errors: unknown[] = [];
		made.context.on('weberror', (e) => errors.push(e.error()));
		await run({ server, browser, ...made });
		expect(errors, 'errors in the page that nobody caught').toEqual([]);
	} finally {
		await browser.close();
		await server.end();
	}
}
