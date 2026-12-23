// The export and import dialogs on a page of their own, for their browser tests
// (playwright.config.ts here).
//   npx vite build --config src/lib/components/exchange/harness/vite.config.ts
import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

const PORT = 5211;
/** What the server sends with every page of the app, less the hashes of its own scripts. */
const POLICY =
	"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-src 'self'; form-action 'self'; frame-ancestors 'none'";

export default defineConfig({
	root: fileURLToPath(new URL('.', import.meta.url)),
	base: './',
	resolve: {
		alias: [{ find: /^\$app\/.*/, replacement: fileURLToPath(new URL('app.ts', import.meta.url)) }]
	},
	plugins: [svelte({ configFile: false, compilerOptions: { runes: true } })],
	build: {
		outDir:
			process.env.HARNESS_OUT ??
			fileURLToPath(new URL('../../../../../node_modules/.cache/exchange', import.meta.url)),
		emptyOutDir: true,
		assetsInlineLimit: 0
	},
	preview: {
		port: PORT,
		strictPort: true,
		headers: { 'Content-Security-Policy': POLICY, 'X-Content-Type-Options': 'nosniff' }
	}
});
