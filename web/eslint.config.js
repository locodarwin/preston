import prettier from 'eslint-config-prettier';
import path from 'node:path';
import js from '@eslint/js';
import svelte from 'eslint-plugin-svelte';
import { defineConfig, includeIgnoreFile } from 'eslint/config';
import globals from 'globals';
import ts from 'typescript-eslint';

const gitignorePath = path.resolve(import.meta.dirname, '.gitignore');

const ownMarkdown = 'Its shared parser keeps every editor there was. Use docs/ownMarkdown.ts.';

export default defineConfig(
	includeIgnoreFile(gitignorePath),
	js.configs.recommended,
	ts.configs.recommended,
	svelte.configs.recommended,
	prettier,
	svelte.configs.prettier,
	{
		languageOptions: { globals: { ...globals.browser, ...globals.node } },
		rules: {
			// typescript-eslint strongly recommend that you do not use the no-undef lint rule on TypeScript projects.
			// see: https://typescript-eslint.io/troubleshooting/faqs/eslint/#i-get-errors-from-the-no-undef-rule-about-global-variables-not-being-defined-even-though-there-are-no-typescript-errors
			'no-undef': 'off'
		}
	},
	{
		files: ['**/*.svelte', '**/*.svelte.ts', '**/*.svelte.js'],
		languageOptions: {
			parserOptions: {
				projectService: true,
				extraFileExtensions: ['.svelte'],
				parser: ts.parser
			}
		}
	},
	{
		files: ['src/**'],
		ignores: ['src/lib/sync/follow.ts', 'src/lib/docs/ownMarkdown.ts'],
		rules: {
			'no-restricted-imports': [
				'error',
				{
					paths: [
						{
							name: 'dexie',
							importNames: ['liveQuery'],
							message:
								'It ends without a word when the database closes. Use follow (sync/follow.ts).'
						},
						{
							name: '@tiptap/markdown',
							message: ownMarkdown
						}
					]
				}
			],
			// The rule above does not see import().
			'no-restricted-syntax': [
				'error',
				{
					selector: "ImportExpression[source.value='@tiptap/markdown']",
					message: ownMarkdown
				}
			]
		}
	},
	{
		// The other suites (e2e/budgets, local and visual) share their windows between tests.
		files: ['e2e/*.e2e.ts', 'e2e/*.last.ts'],
		rules: {
			'no-restricted-imports': [
				'error',
				{
					paths: [
						{
							name: '@playwright/test',
							message: 'Its test leaves windows open. Use e2e/test.ts, which has all the rest too.'
						}
					]
				}
			],
			'no-restricted-syntax': [
				'error',
				{
					selector:
						"CallExpression[callee.name='test'] CallExpression[callee.property.name='route']",
					message: 'The service worker can send past this. Use routed (e2e/test.ts) for test.'
				}
			]
		}
	}
);
