import { defineConfig } from 'vitest/config';
import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { startupChunks } from './scripts/startup-chunks.mjs';

export default defineConfig({
	server: {
		// make dev: the Go server runs on 8894 and Vite proxies the API to it.
		port: 5194,
		strictPort: true,
		proxy: {
			// The API reference at /api/docs is a page of the app.
			'^/api/(?!docs)': 'http://127.0.0.1:8894',
			'/healthz': 'http://127.0.0.1:8894'
		}
	},
	build: {
		// Never inline assets as data: URLs; the CSP only allows files from 'self'.
		assetsInlineLimit: 0
	},
	plugins: [
		startupChunks(),
		{
			// Math's fonts once, as every browser this runs in takes them, and not in three formats.
			name: 'math-fonts',
			enforce: 'pre',
			transform: (code, id) =>
				id.split('?')[0].endsWith('/katex.min.css')
					? { code: code.replace(/,url\([^)]*\.(?:woff|ttf)\) format\("[a-z]+"\)/g, ''), map: null }
					: undefined
		},
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			// A single-page app: every unknown path gets index.html, which the Go
			// server embeds and serves for client-side routes. Every file also
			// gets .br and .gz copies, which the server sends to browsers that
			// take them (server/internal/httpapi/spa.go).
			adapter: adapter({ fallback: 'index.html', precompress: true })
		})
	],
	test: {
		expect: { requireAssertions: true },
		projects: [
			{
				extends: './vite.config.ts',
				test: {
					name: 'server',
					environment: 'node',
					include: ['src/**/*.{test,spec}.{js,ts}'],
					exclude: ['src/**/*.svelte.{test,spec}.{js,ts}']
				}
			}
		]
	}
});
