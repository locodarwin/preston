// The manuscript in real browsers, on the harness alone (vite.config.ts here).
//   npx playwright test --config src/lib/manuscript/harness/playwright.config.ts
// WebKit needs the libraries in Playwright's own image; run it there with
// HARNESS_BUILT=1, after a build here:
//   podman run --rm --network=none --security-opt label=disable -v "$PWD":/web -w /web \
//     -e HARNESS_BUILT=1 mcr.microsoft.com/playwright:v1.64.1-noble \
//     npx playwright test --config src/lib/manuscript/harness/playwright.config.ts --project webkit
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

const port = 5199;
const web = fileURLToPath(new URL('../../../..', import.meta.url));
const vite = 'npx vite';
const config = '--config src/lib/manuscript/harness/vite.config.ts';
const build = process.env.HARNESS_BUILT ? '' : `${vite} build ${config} && `;

export default defineConfig({
	testDir: '.',
	testMatch: '*.pw.ts',
	outputDir: `${web}/test-results/manuscript`,
	// The limits are measured, so nothing else runs beside them.
	workers: process.env.HARNESS_WORKERS ? Number(process.env.HARNESS_WORKERS) : 4,
	fullyParallel: true,
	timeout: 60_000,
	reporter: 'list',
	use: { baseURL: `http://localhost:${port}`, viewport: { width: 1280, height: 800 } },
	projects: [
		{ name: 'chromium', use: { ...devices['Desktop Chrome'] }, testIgnore: 'limits.pw.ts' },
		{ name: 'firefox', use: { ...devices['Desktop Firefox'] }, testIgnore: 'limits.pw.ts' },
		{ name: 'webkit', use: { ...devices['Desktop Safari'] }, testIgnore: 'limits.pw.ts' },
		{ name: 'limits', use: { ...devices['Desktop Chrome'] }, testMatch: 'limits.pw.ts' }
	],
	webServer: {
		command: `${build}${vite} preview ${config}`,
		cwd: web,
		url: `http://localhost:${port}`,
		reuseExistingServer: false
	}
});
