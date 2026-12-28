import { devices } from '@playwright/test';
import base from './playwright.config';

// Writing in Firefox, whose cursor and focus go their own ways: make test-firefox. Left out are
// tests that use what only Chromium has, or that stand in for an Android keyboard.
export default {
	...base,
	// Each window takes about a gigabyte.
	workers: 3,
	projects: [
		base.projects![0],
		{
			name: 'firefox',
			testMatch:
				/\/(editor|writing|sync|quicknote|undo|unsent|sameline|listkeys|enterkey|today|notes|noteparts|noteformatting|lists|links|imageplace|tablemath|noteadditions|comments|search|pasting)\.e2e\.ts$/,
			grepInvert:
				/what is typed right after Backspace is all there while|no key said|a title too long for one line/,
			dependencies: ['setup'],
			use: { ...devices['Desktop Firefox'] }
		}
	]
};
