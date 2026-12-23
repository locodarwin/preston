// The harness on its own, without the app around it: the manuscript's browser
// tests (playwright.config.ts here) build this and not all of Preston.
//   npx vite build --config src/lib/manuscript/harness/vite.config.ts
import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

export default defineConfig({
	root: fileURLToPath(new URL('.', import.meta.url)),
	base: './',
	plugins: [svelte({ configFile: false, compilerOptions: { runes: true } })],
	build: {
		outDir:
			process.env.HARNESS_OUT ??
			fileURLToPath(new URL('../../../../node_modules/.cache/manuscript', import.meta.url)),
		emptyOutDir: true,
		assetsInlineLimit: 0
	},
	worker: { format: 'es' },
	server: { port: 5199, strictPort: true },
	preview: { port: 5199, strictPort: true }
});
