import { describe, expect, it } from 'vitest';
import { renamedIn } from './renamedTag';

describe('renamedIn', () => {
	it('tells a rename or a merge from tags put on and taken off', () => {
		expect(renamedIn(['a', 'house'], ['a', 'home'])).toEqual({ from: 'house', to: 'home' });
		expect(renamedIn(['house', 'house/roof'], ['home', 'home/roof'])).toEqual({
			from: 'house',
			to: 'home'
		});
		expect(renamedIn(['house/roof', 'house/wall'], ['home/roof', 'home/wall'])).toEqual({
			from: 'house',
			to: 'home'
		});
		expect(renamedIn(['a'], ['a', 'b'])).toBeNull();
		expect(renamedIn(['a', 'b'], ['a'])).toBeNull();
		expect(renamedIn(['a', 'b'], ['a', 'c', 'd'])).toBeNull();
		expect(renamedIn([], ['a'])).toBeNull();
	});
});
