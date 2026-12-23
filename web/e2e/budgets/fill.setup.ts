import { test as setup } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUDGET_DATA, BUDGET_SERVER } from '../../playwright.budgets.config';
import { fill } from '../../scripts/fill.mjs';

setup('fill a notebook with 5,000 sections', () => {
	setup.setTimeout(120_000);
	const data = join(import.meta.dirname, '../..', BUDGET_DATA);
	writeFileSync(join(data, 'notebook'), fill(BUDGET_SERVER, join(data, 'server.log'), 5000));
});
