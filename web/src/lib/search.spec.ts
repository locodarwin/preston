import { describe, expect, it } from 'vitest';
import { score } from './search';

describe('score', () => {
	it('ranks whole, start, word start, anywhere and every word', () => {
		expect(score('Archive', 'archive')).toBe(100);
		expect(score('Archive zero', 'archive')).toBe(80);
		expect(score('Go to Archive', 'archive')).toBe(60);
		expect(score('Sandbox', 'box')).toBe(40);
		expect(score('Add a hose to the list', 'list hose')).toBe(20);
		expect(score('Add a hose', 'nothing')).toBe(0);
	});

	it('matches everything a little on an empty query, and nothing in missing text', () => {
		expect(score('Anything', '')).toBe(1);
		expect(score(null, 'a')).toBe(0);
		expect(score(undefined, 'a')).toBe(0);
	});
});
