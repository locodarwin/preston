import { defineConfig, devices } from '@playwright/test';

// Browser tests run against the real binary, so the embedded build, the
// routing, the security headers and sign-in are all part of what is
// tested. The server sends email to a directory the tests read, and its
// log (where the setup link appears) goes to a file.
// PRESTON_E2E_PORT runs a second server beside one already under test.
const PORT = process.env.PRESTON_E2E_PORT || '4273';
// PRESTON_E2E_HOST is another name for this computer. Browsers trust localhost as they do HTTPS;
// at any other name over plain HTTP, as on a home network, there is no service worker, no
// passkey and no navigator.locks. Fedora's /etc/hosts has localhost.localdomain.
export const HOST = process.env.PRESTON_E2E_HOST || 'localhost';
export const SERVER = `http://${HOST}:${PORT}`;
/** Another site with pictures, inside the network, that the server may fetch from. */
export const IMAGE_SITE = `http://127.0.0.1:${Number(PORT) + 100}`;
// make test-e2e gives each of its shards a new folder, and has built the program already.
const FRESH = process.env.PRESTON_E2E_DIR;
const DIR = FRESH || 'tmp/e2e';
export const DATA = `../${DIR}`;

export default defineConfig({
	testDir: 'e2e',
	outputDir: `test-results/${PORT}`,
	fullyParallel: true,
	// One server for every test: left to itself Playwright takes half the cores,
	// and at 16 workers ordinary waits run out on pages that have nothing wrong.
	workers: 6,
	// CI shares its computer with other jobs, so it waits longer.
	timeout: process.env.CI ? 60_000 : 30_000,
	expect: { timeout: process.env.CI ? 10_000 : 5_000 },
	reporter: process.env.CI ? 'github' : 'list',
	use: { baseURL: SERVER },
	projects: [
		{ name: 'setup', testMatch: /global\.setup\.ts/ },
		{
			name: 'desktop',
			testMatch: '**/*.e2e.ts',
			dependencies: ['setup'],
			use: { ...devices['Desktop Chrome'] }
		},
		{
			name: 'phone',
			testMatch: '**/*.e2e.ts',
			dependencies: ['setup'],
			use: { ...devices['Pixel 7'] }
		},
		// Tests that change how everyone signs in (requiring a second step) run
		// after the rest. CI runs desktop alone, so there they wait for that;
		// PRESTON_E2E_LAST=alone runs them straight after the setup.
		{
			name: 'last',
			testMatch: '**/*.last.ts',
			dependencies:
				process.env.PRESTON_E2E_LAST === 'alone'
					? ['setup']
					: process.env.CI
						? ['desktop']
						: ['desktop', 'phone'],
			use: { ...devices['Desktop Chrome'] }
		}
	],
	webServer: [
		{
			command: [
				FRESH
					? `cd .. && mkdir -p ${DIR}/exports`
					: 'cd .. && make build && rm -rf tmp/e2e && mkdir -p tmp/e2e/exports',
				`&& ./bin/preston serve --update-check off --listen 127.0.0.1:${PORT} --base-url ` + SERVER,
				`--data-dir ${DIR}/data --smtp-url file://$PWD/${DIR}/mail --sign-in-rate 1000 --invite-rate 10000`,
				`--imap-url file://$PWD/${DIR}/inbox --inbound-address 'preston+{token}@example.com' --imap-poll 1`,
				`--export-dir $PWD/${DIR}/exports`,
				// The organization sign-in's stand-in provider is on this computer.
				'--oidc-allow-private on',
				`--image-link-allow 127.0.0.1:${Number(PORT) + 100}`,
				`--log-format text 2>&1 | tee ${DIR}/server.log`
			].join(' '),
			url: SERVER + '/healthz',
			timeout: 180_000,
			reuseExistingServer: false
		},
		{
			command: `node e2e/fixtures/imagesite.mjs ${Number(PORT) + 100}`,
			url: IMAGE_SITE + '/healthz',
			reuseExistingServer: false
		}
	]
});
