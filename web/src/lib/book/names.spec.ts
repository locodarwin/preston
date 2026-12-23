import { describe, expect, it } from 'vitest';
import { ROLE_NAMES, sectionName, starterSections } from './names';
import { SECTION_ROLES } from './types';

describe('sectionName', () => {
	const of = (kind: 'part' | 'chapter' | 'scene' | 'matter', title: string, role = '') =>
		({ kind, title, role }) as Parameters<typeof sectionName>[0];

	it('puts the number of a chapter or part with its title', () => {
		expect(sectionName(of('chapter', 'The gate'), 3)).toBe('3. The gate');
		expect(sectionName(of('chapter', ' '), 3)).toBe('Chapter Three');
		expect(sectionName(of('part', 'Spring'), 1)).toBe('Part One: Spring');
		expect(sectionName(of('part', ''), 1)).toBe('Part One');
		expect(sectionName(of('chapter', ''), 3, 'de-DE')).toBe('Chapter 3');
		expect(sectionName(of('part', 'Spring'))).toBe('Spring');
		expect(sectionName(of('part', ''))).toBe('Part');
	});

	it('says what an untitled section is', () => {
		expect(sectionName(of('scene', ''))).toBe('Untitled scene');
		expect(sectionName(of('chapter', '', 'prologue'))).toBe('Prologue');
		expect(sectionName(of('matter', '', 'about-author'))).toBe('About the author');
	});
});

it('names every role', () => {
	for (const role of SECTION_ROLES) if (role) expect(ROLE_NAMES[role], role).toBeTruthy();
});

it('starts a long book with a chapter to write in, and a short piece with one text', () => {
	expect(starterSections('memoir')).toEqual(['chapter', 'scene']);
	expect(starterSections('essay')).toEqual(['scene']);
});
