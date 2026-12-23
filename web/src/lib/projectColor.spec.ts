import { expect, it } from 'vitest';
import { nextColor, projectColor } from './projectColor';

it('starts a new one with the color used least, in an order that tells neighbors apart', () => {
	expect(nextColor([])).toBe('blue');
	expect(nextColor(['blue'])).toBe('red');
	expect(nextColor(['blue', 'red', 'blue'])).toBe('green');
});

it('is blue when the name is of no color here', () => {
	expect(projectColor('teal')).toBe('teal');
	expect(projectColor('mauve')).toBe('blue');
});
