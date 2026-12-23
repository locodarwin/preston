import { defineConfig, devices } from '@playwright/test';

// The browser's performance budgets, measured on
// a server of their own holding a made-up library of 5,000 sections
// (e2e/budgets/fill.setup.ts), so its data never meets the functional tests'. It runs the binary `make build`
// made; `make budgets` builds it first. One test at a time, so nothing
// else competes for the machine while it is timed. PRESTON_BUDGET_PORT runs
// it beside another server already on 4274.
const PORT = process.env.PRESTON_BUDGET_PORT || '4274';
export const BUDGET_SERVER = `http://localhost:${PORT}`;
export const BUDGET_DATA = '../tmp/budgets';

export default defineConfig({
	testDir: 'e2e/budgets',
	workers: 1,
	fullyParallel: false,
	// Shared runners are noisy: one more try there, none here.
	retries: process.env.CI ? 1 : 0,
	reporter: process.env.CI ? 'github' : 'list',
	use: { baseURL: BUDGET_SERVER },
	projects: [
		{ name: 'fill', testMatch: '**/*.setup.ts' },
		{
			name: 'budgets',
			testMatch: '**/*.budget.ts',
			dependencies: ['fill'],
			use: { ...devices['Desktop Chrome'] }
		}
	],
	webServer: {
		command: [
			'cd .. && test -x bin/preston && rm -rf tmp/budgets && mkdir -p tmp/budgets',
			`&& ./bin/preston serve --update-check off --listen 127.0.0.1:${PORT} --base-url ` +
				BUDGET_SERVER,
			'--data-dir tmp/budgets/data --log-format text --log-level warn 2>&1 | tee tmp/budgets/server.log'
		].join(' '),
		url: BUDGET_SERVER + '/healthz',
		timeout: 120_000,
		reuseExistingServer: false
	}
});
