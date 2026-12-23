// The desktop app on Linux can't tell a frame from the window, so a script in
// a frame of Preston's own could write to the Markdown folder as a page can.
// Every frame the app makes is listed here with why none runs in it. (Pages
// and files of the server's can't be framed with their scripts: `frame-ancestors
// 'none'` and `sandbox` in server/internal/httpapi, tested there.)
import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const FRAMES: Record<string, RegExp> = {
	// A book's own content: sandboxed, with no allow-scripts.
	'lib/components/exchange/EpubPreview.svelte': /<iframe[^>]*\ssandbox="allow-same-origin"/,
	// Codes the server made up, set as plain text.
	'lib/components/security/RecoveryCodes.svelte': /pre\.textContent = text;\s*frame\.srcdoc = /
};

it('shows nothing in a frame that could run a script', () => {
	const src = new URL('../../', import.meta.url);
	const found = readdirSync(src, { recursive: true, encoding: 'utf8' })
		.map((f) => f.replaceAll('\\', '/'))
		.filter((f) => /\.(svelte|ts|html)$/.test(f) && !/\.spec\.ts$|\.pw\.ts$|\/harness\//.test(f))
		.filter((f) =>
			/<(iframe|object|embed|frame|portal)[\s>]|createElement\(\s*['"`](iframe|object|embed|frame)/.test(
				readFileSync(new URL(f, src), 'utf8').replace(/^\s*(\/\/|\*).*$/gm, '')
			)
		);
	expect(found.sort()).toEqual(Object.keys(FRAMES).sort());
	for (const f of found) {
		const text = readFileSync(new URL(f, src), 'utf8');
		expect(text, f).toMatch(FRAMES[f]);
		expect(text, f).not.toContain('allow-scripts');
	}
});
