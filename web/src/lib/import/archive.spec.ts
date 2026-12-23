import { describe, expect, it } from 'vitest';
import { cleanPath, given, openZip, resolvePath, withoutRoot } from './archive';
import { zip } from './zipFixture';

describe('files from outside', () => {
	it('keep to their own folder', () => {
		for (const bad of ['../a', 'a/../../b', '/a', '\\\\host\\a', 'C:/a', 'a/..'])
			expect(cleanPath(bad), bad).toBeNull();
		expect(cleanPath('a\\b/./c.txt')).toBe('a/b/c.txt');
		expect(resolvePath('a/b.md', '../c.png')).toBe('c.png');
		expect(resolvePath('a/b.md', '../../c.png')).toBeNull();
	});

	it('are limited in number and in what they unpack to', async () => {
		const x = { path: 'a', bytes: new Uint8Array(1) };
		expect(() => given(Array(20_001).fill(x))).toThrow(/more files/);
		const bomb = openZip(zip({ 'a.txt': new Uint8Array(40 << 20) }));
		await expect(bomb[0].read()).rejects.toThrow();
		await expect(openZip(zip({ 'a.txt': 'four' }))[0].read(3)).rejects.toThrow();
	});

	it('leave out what a computer adds, and the folder around them all', () => {
		const names = openZip(zip({ '__MACOSX/b/._a.md': 'x', 'b/.DS_Store': 'x', 'b/a.md': 'y' }));
		expect(withoutRoot(names).files.map((f) => f.path)).toEqual(['a.md']);
		expect(withoutRoot(names).root).toBe('b');
	});
});
