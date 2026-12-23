import { describe, expect, it } from 'vitest';
import type { SectionRow } from '../manuscript/source';
import { numbersOf } from './numbers';

const row = (id: string, over: Partial<SectionRow> = {}): SectionRow => ({
	id,
	parentId: null,
	kind: 'chapter',
	role: '',
	title: '',
	numbered: true,
	included: true,
	sortKey: id,
	...over
});

describe('numbersOf', () => {
	it('counts chapters through the parts, passing over roles, unnumbered ones and what is left out', () => {
		const numbers = numbersOf([
			row('prologue', { role: 'prologue' }),
			row('p1', { kind: 'part' }),
			row('c1', { parentId: 'p1' }),
			row('s1', { parentId: 'c1', kind: 'scene' }),
			row('cut', { included: false }),
			row('letter', { numbered: false }),
			row('p2', { kind: 'part' }),
			row('c2', { parentId: 'p2' })
		]);
		expect(Object.fromEntries(numbers)).toEqual({ p1: 1, c1: 1, p2: 2, c2: 2 });
	});
});
