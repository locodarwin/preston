import { expect, test } from 'vitest';
import { exportHref } from '../../sync/exchange';
import { lookSummary } from './look';

test('what an import would make, in words', () => {
	expect(lookSummary({ new: {}, changed: 0, beside: 0 })).toBe('Nothing new');
	expect(
		lookSummary({
			new: { subnotebook: 1, note: 1200, note_attachment: 2, file: 1, note_field: 4 },
			changed: 1,
			beside: 2
		})
	).toBe(
		'1 subnotebook, 1,200 notes, 3 pictures and files new; 1 note changed; 2 notes beside those that are here'
	);
});

test('the address of an export', () => {
	expect(exportHref({ ws: 'w', name: 'All' }, false)).toBe('/api/v1/notebooks/w/export');
	expect(exportHref({ ws: 'w', name: 'Two', noteIds: ['a', 'b'] }, true)).toBe(
		'/api/v1/notebooks/w/export?note=a&note=b&history=true'
	);
});
