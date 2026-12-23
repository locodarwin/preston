import { afterEach, describe, expect, it, vi } from 'vitest';
import { leave } from './leave';
import { folderApp } from './markdownFolder/made.svelte';
import { toasts } from './toasts.svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}) }));
vi.mock('$app/paths', () => ({ resolve: (path: string) => path }));
vi.mock('./signout', async () => {
	const { folderApp } = await import('./markdownFolder/made.svelte');
	return {
		warnOfUnsent: async () => false,
		// Signing out forgets what is known of the folder, as folders.svelte.ts does.
		signOutHere: async () => void (folderApp.hasFiles = false)
	};
});

describe('signing out', () => {
	afterEach(() => {
		toasts.items = [];
		folderApp.hasFiles = false;
	});

	it('says that the readable copies stay, where there are any', async () => {
		await leave();
		expect(toasts.items).toEqual([]);
		folderApp.hasFiles = true;
		await leave();
		expect(toasts.items.map((t) => t.message)).toEqual([
			'You are signed out. The readable copies in Documents/Preston stay on this computer.'
		]);
	});
});
