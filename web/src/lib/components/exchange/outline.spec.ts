import { describe, expect, it } from 'vitest';
import { p, section, body } from '../../export/testBook';
import { outlineOf } from './outline';
import { pagesSummary, pageTree } from './pageTree';

describe('the outline of an import', () => {
	it('counts each section with what is in it, and numbers chapters as they stand', () => {
		const outline = outlineOf(
			[
				section('matter', '', { role: 'dedication', body: body(p('For Wren')) }),
				section('part', 'Ebb', {
					children: [
						section('chapter', '', {
							children: [
								section('scene', '', { body: body(p('The tide went'), p('out')) }),
								section('scene', 'The boat', { body: body(p('It had a name')) })
							]
						}),
						section('chapter', 'Interlude', { role: 'interlude', numbered: false })
					]
				}),
				section('chapter', 'Flow')
			],
			[{ name: 'a.png', mime: 'image/png', bytes: new Uint8Array() }]
		);
		expect(outline.summary).toBe('1 part, 3 chapters, 2 scenes, 1 other page, 10 words, 1 picture');
		const [dedication, part, flow] = outline.rows;
		expect(dedication).toMatchObject({ name: 'Dedication', start: 'For Wren', words: 2 });
		expect(part).toMatchObject({ name: 'Part One: Ebb', words: 8, start: '' });
		expect(part.children[0]).toMatchObject({ name: 'Chapter One', words: 8 });
		expect(part.children[0].children[0]).toMatchObject({
			name: 'Untitled scene',
			start: 'The tide went out',
			words: 4
		});
		expect(part.children[1].name).toBe('Interlude');
		expect(flow.name).toBe('2. Flow');
	});

	it('says so when there is nothing', () => {
		expect(outlineOf([])).toEqual({ rows: [], summary: 'Nothing', words: 0 });
	});
});

describe('the tree of imported pages', () => {
	const page = (path: string, parent: string | null) => ({
		path,
		title: path.toUpperCase(),
		parent,
		body: {}
	});

	it('puts pages under their parents, and loses none', () => {
		const tree = pageTree({
			pages: [page('b', 'a'), page('a', null), page('lost', 'gone'), page('x', 'y'), page('y', 'x')]
		});
		const names = (rows: typeof tree): unknown[] => rows.map((r) => [r.path, names(r.children)]);
		expect(names(tree)).toEqual([
			['a', [['b', []]]],
			['lost', []],
			['x', []],
			['y', []]
		]);
	});

	it('says how much there is', () => {
		const file = (mime: string) => ({ name: 'f', mime, bytes: new Uint8Array() });
		expect(
			pagesSummary({
				pages: [page('a', null)],
				files: [file('image/png'), file('application/pdf')],
				planned: ['b', 'c'],
				notices: []
			})
		).toBe('1 page, 1 picture, 1 other file, 2 planned pages');
	});
});
