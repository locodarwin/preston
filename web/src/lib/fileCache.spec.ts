import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	FILES_CACHE,
	forgetFiles,
	forgetFilesBut,
	forgetNoteFiles,
	isFilePath,
	overLimit
} from './fileCache';

describe('isFilePath', () => {
	it("knows a file's address and nothing else in the API", () => {
		expect(isFilePath('/api/v1/notebooks/w/attachments/a/file')).toBe(true);
		expect(isFilePath('/api/v1/notebooks/w/file-versions/v/file')).toBe(true);
		expect(isFilePath('/api/v1/avatars/k')).toBe(true);
		expect(isFilePath('/api/v1/notebooks/w/attachments/a')).toBe(false);
		expect(isFilePath('/api/v1/notebooks/w/sync/bootstrap')).toBe(false);
		expect(isFilePath('/api/v1/me/exports/e/file')).toBe(false);
	});
});

describe('overLimit', () => {
	const held = [
		{ id: 'oldest', size: 40 },
		{ id: 'middle', size: 40 },
		{ id: 'newest', size: 40 }
	];
	it('lets go of the oldest until the rest fit', () => {
		expect(overLimit(held, 90).map((f) => f.id)).toEqual(['oldest']);
		expect(overLimit(held, 50).map((f) => f.id)).toEqual(['oldest', 'middle']);
	});
	it('keeps everything that fits', () => {
		expect(overLimit(held, 120)).toEqual([]);
	});
});

describe('letting go of files', () => {
	afterEach(() => vi.unstubAllGlobals());
	const at = (path: string) => `http://localhost/api/v1/notebooks/${path}/file`;
	function holding(...paths: string[]) {
		const held = new Set(paths.map(at));
		vi.stubGlobal('caches', {
			has: async (name: string) => name === FILES_CACHE,
			open: async () => ({
				keys: async () => [...held].map((url) => ({ url })),
				delete: async ({ url }: { url: string }) => held.delete(url)
			})
		});
		return held;
	}

	it("takes a note's own files, and no others", async () => {
		const held = holding(
			'w/attachments/a',
			'w/attachments/b',
			'w/file-versions/a',
			'v/attachments/a'
		);
		await forgetNoteFiles('w', ['a']);
		expect([...held]).toEqual([
			at('w/attachments/b'),
			at('w/file-versions/a'),
			at('v/attachments/a')
		]);
	});

	it("takes all of a notebook's", async () => {
		const held = holding('w/attachments/a', 'w/file-versions/a', 'v/attachments/a');
		await forgetFiles('w');
		expect([...held]).toEqual([at('v/attachments/a')]);
	});

	it("takes those of a notebook's that nothing here speaks of", async () => {
		const held = holding(
			'w/attachments/a',
			'w/file-versions/b',
			'w/attachments/c',
			'v/file-versions/b'
		);
		await forgetFilesBut('w', (id) => id === 'c');
		expect([...held]).toEqual([at('w/attachments/c'), at('v/file-versions/b')]);
	});
});
