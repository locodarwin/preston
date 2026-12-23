import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lastOpen, lastSection, noteOpen } from './lastOpen';

describe('the section last open', () => {
	const stored = new Map<string, string>();
	beforeEach(() => {
		stored.clear();
		vi.stubGlobal('localStorage', {
			getItem: (k: string) => stored.get(k) ?? null,
			setItem: (k: string, v: string) => void stored.set(k, v)
		});
	});
	afterEach(() => vi.unstubAllGlobals());

	it('is kept for each project, and the project for each library', () => {
		expect(lastOpen('w')).toBeNull();
		noteOpen('w', 'p1', 's1');
		noteOpen('w', 'p2', 's2');
		noteOpen('other', 'p3', 's3');
		noteOpen('w', 'p1', 's4');
		expect(lastOpen('w')).toEqual({ projectId: 'p1', sectionId: 's4' });
		expect(lastOpen('other')).toEqual({ projectId: 'p3', sectionId: 's3' });
		expect(lastSection('p2')).toBe('s2');
		expect(lastSection('none')).toBeNull();
	});

	it('forgets the oldest projects when there are many', () => {
		noteOpen('w', 'first', 's');
		for (let i = 0; i < 200; i++) noteOpen('w', `p${i}`, 's');
		expect(lastSection('first')).toBeNull();
		expect(lastSection('p0')).toBe('s');
	});

	it('reads nothing from junk', () => {
		for (const junk of ['not json', 'null', '[]', '{"project":[1],"section":{"p":2}}']) {
			stored.set('preston.lastOpen', junk);
			expect(lastOpen('w')).toBeNull();
			expect(lastSection('p')).toBeNull();
		}
	});
});
