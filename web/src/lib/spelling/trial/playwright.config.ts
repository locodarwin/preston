// The spelling plugin in real browsers. From the web folder:
//
//   npx playwright test -c src/lib/spelling/trial/playwright.config.ts
//
// The "budgets" subnotebook measures typing in a text of 200,000 words on a processor
// slowed ten times; it runs by itself so nothing else is on the machine's mind.
import { defineConfig, devices } from '@playwright/test';

const PORT = process.env.PRESTON_SPELLING_PORT || '4387';
const config = 'src/lib/spelling/trial/vite.config.ts';

export default defineConfig({
	testDir: '.',
	testMatch: 'trial.pw.ts',
	outputDir: '../../../../test-results/spelling',
	fullyParallel: true,
	workers: 3,
	reporter: 'list',
	use: { baseURL: `http://localhost:${PORT}` },
	projects: [
		{ name: 'chromium', use: { ...devices['Desktop Chrome'] } },
		{ name: 'firefox', use: { ...devices['Desktop Firefox'] } },
		{ name: 'webkit', use: { ...devices['Desktop Safari'] } },
		{
			name: 'budgets',
			testMatch: 'budgets.pw.ts',
			workers: 1,
			use: {
				...devices['Desktop Chrome'],
				launchOptions: { args: ['--enable-precise-memory-info', '--js-flags=--expose-gc'] }
			}
		}
	],
	webServer: {
		command: `npx vite build -c ${config} && npx vite preview -c ${config} --port ${PORT} --strictPort`,
		cwd: '../../../..',
		url: `http://localhost:${PORT}`,
		timeout: 60_000,
		reuseExistingServer: false
	}
});
