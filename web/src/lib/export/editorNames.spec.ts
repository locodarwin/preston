import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import * as extensions from '../docs/extensions';
import * as formatting from '../docs/formatting';
import * as names from './editorNames';

it('has the names the editor has', () => {
	expect(names.CALLOUT_NAMES).toEqual(extensions.CALLOUT_NAMES);
	expect([...names.HIGHLIGHT_COLORS].sort()).toEqual([...formatting.HIGHLIGHT_COLORS].sort());
	expect([...names.PAGE_FONTS].sort()).toEqual([...formatting.PAGE_FONTS].sort());
	expect(names.SIZE_SCALE).toEqual({
		small: formatting.SIZE_SCALE.small,
		large: formatting.SIZE_SCALE.large,
		huge: formatting.SIZE_SCALE.huge
	});
	expect(names.IMAGE_SIDES).toEqual([...formatting.IMAGE_SIDES]);
	for (const size of [null, 9, 10, 55, 100, 101, 1.5, '50'])
		expect(names.imageSize(size)).toBe(formatting.imageSize(size));
	const tokens = readFileSync(new URL('../styles/tokens.css', import.meta.url), 'utf8');
	for (const [name, hex] of Object.entries(names.HIGHLIGHT_HEX))
		expect(tokens).toContain(`--highlight-${name}: ${hex};`);
});
