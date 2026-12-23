// The export and import dialogs in real browsers, on their own page (vite.config.ts here).
//   npx playwright test --config src/lib/components/exchange/harness/playwright.config.ts
// WebKit needs the libraries in Playwright's own image; run it there with
// HARNESS_BUILT=1, after a build here:
//   podman run --rm --init --network=none --security-opt label=disable -v "$PWD":/web -w /web \
//     -e HARNESS_BUILT=1 mcr.microsoft.com/playwright:v1.64.1-noble npx playwright test \
//     --config src/lib/components/exchange/harness/playwright.config.ts --project webkit
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

const PORT = 5211;
const web = fileURLToPath(new URL('../../../../..', import.meta.url));
const config = '--config src/lib/components/exchange/harness/vite.config.ts';
const build = process.env.HARNESS_BUILT ? '' : `npx vite build ${config} && `;

export default defineConfig({
	testDir: '.',
	testMatch: '*.pw.ts',
	outputDir: `${web}/test-results/exchange`,
	workers: 3,
	fullyParallel: true,
	timeout: 60_000,
	reporter: 'list',
	use: { baseURL: `http://localhost:${PORT}`, viewport: { width: 1280, height: 800 } },
	projects: [
		{ name: 'chromium', use: { ...devices['Desktop Chrome'] } },
		{ name: 'firefox', use: { ...devices['Desktop Firefox'] } },
		{ name: 'webkit', use: { ...devices['Desktop Safari'] } }
	],
	webServer: {
		command: `${build}npx vite preview ${config}`,
		cwd: web,
		url: `http://localhost:${PORT}`,
		reuseExistingServer: false
	}
});
