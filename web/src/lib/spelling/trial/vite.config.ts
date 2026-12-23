// Builds and serves the trial page by itself, under the content policy the
// server gives the app, so whatever the policy forbids fails here too.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const web = fileURLToPath(new URL('../../../../', import.meta.url));

export default defineConfig({
	root: fileURLToPath(new URL('.', import.meta.url)),
	publicDir: web + 'static',
	build: {
		outDir: web + 'node_modules/.cache/spelling-trial',
		emptyOutDir: true,
		assetsInlineLimit: 0
	},
	preview: {
		headers: {
			'Content-Security-Policy':
				"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; worker-src 'self' blob:",
			// Lets the page measure its own memory, the worker's with it.
			'Cross-Origin-Opener-Policy': 'same-origin',
			'Cross-Origin-Embedder-Policy': 'require-corp'
		}
	}
});
