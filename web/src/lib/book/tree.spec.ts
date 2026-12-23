import { describe, expect, it } from 'vitest';
import {
	flat,
	MAX_DEPTH,
	mayHold,
	placeForMatter,
	placeForNew,
	placeToDrop,
	placeToMove,
	treeOf,
	under,
	type Place,
	type TreeSection
} from './tree';
import type { SectionKind, SectionRole } from './types';

/** Sections written as "kind id parent", in order, each with a key of its own. */
function sections(...lines: string[]): TreeSection[] {
	return lines.map((line, i) => {
		const [kind, id, parent] = line.split(' ');
		const [name, role = ''] = kind!.split(':');
		return {
			id: id!,
			parentId: parent ?? null,
			kind: name as SectionKind,
			role: role as SectionRole,
			title: id!,
			numbered: !role,
			sortKey: `k${String(i).padStart(2, '0')}`
		};
	});
}

const BOOK = sections(
	'matter:title-page title',
	'part p1',
	'chapter c1 p1',
	'scene s1 c1',
	'scene s2 c1',
	'chapter c2 p1',
	'part p2',
	'chapter c3 p2',
	'scene s3 c3',
	'chapter:epilogue end',
	'matter:about-author about'
);
const tree = treeOf(BOOK);
/** A place said by names: its parent, and the siblings before and after it. */
const say = (p: Place | null, all = BOOK) => {
	const name = (key: string | null) => all.find((s) => s.sortKey === key)?.id ?? null;
	return p && [p.parentId, name(p.before), name(p.after)];
};

describe('treeOf', () => {
	it('nests sections and reads from top to bottom', () => {
		expect(flat(tree).map((n) => [n.section.id, n.depth])).toEqual([
			['title', 1],
			['p1', 1],
			['c1', 2],
			['s1', 3],
			['s2', 3],
			['c2', 2],
			['p2', 1],
			['c3', 2],
			['s3', 3],
			['end', 1],
			['about', 1]
		]);
	});

	it('shows a section whose parent is gone, and two inside each other', () => {
		const ids = (list: TreeSection[]) => flat(treeOf(list)).map((n) => n.section.id);
		expect(ids(sections('scene a gone', 'chapter b'))).toEqual(['a', 'b']);
		expect(ids(sections('part a b', 'part b a', 'chapter c')).sort()).toEqual(['a', 'b', 'c']);
	});
});

describe('under', () => {
	it('lists what is inside, and ends on a loop', () => {
		expect(under(BOOK, 'p1').map((s) => s.id)).toEqual(['c1', 's1', 's2', 'c2']);
		expect(under(sections('part a b', 'part b a'), 'a').map((s) => s.id)).toEqual(['b']);
	});
});

describe('mayHold', () => {
	it('lets a chapter hold scenes only, and a scene nothing', () => {
		expect(mayHold(null, 'scene')).toBe(true);
		expect(mayHold('part', 'chapter')).toBe(true);
		expect(mayHold('chapter', 'scene')).toBe(true);
		expect(mayHold('chapter', 'chapter')).toBe(false);
		expect(mayHold('scene', 'scene')).toBe(false);
		expect(mayHold('matter', 'scene')).toBe(false);
	});
});

describe('placeForNew', () => {
	it('puts a section after the one selected, or in it when it can hold it', () => {
		expect(say(placeForNew(tree, 'scene', 's1'))).toEqual(['c1', 's1', 's2']);
		expect(say(placeForNew(tree, 'scene', 'c1'))).toEqual(['c1', 's2', null]);
		expect(say(placeForNew(tree, 'chapter', 's1'))).toEqual(['p1', 'c1', 'c2']);
		expect(say(placeForNew(tree, 'chapter', 'p1'))).toEqual(['p1', 'c2', null]);
		expect(say(placeForNew(tree, 'part', 's1'))).toEqual([null, 'p1', 'p2']);
	});

	it('goes last with nothing selected, before the back matter', () => {
		expect(say(placeForNew(tree, 'chapter'))).toEqual([null, 'p2', 'end']);
		expect(placeForNew([], 'chapter')).toEqual({ parentId: null, before: null, after: null });
	});
});

describe('placeForMatter', () => {
	it('puts front matter after what there is, and back matter at the end', () => {
		expect(say(placeForMatter(tree, 'dedication'))).toEqual([null, 'title', 'p1']);
		expect(say(placeForMatter(tree, 'also-by'))).toEqual([null, 'about', null]);
	});
});

describe('placeToMove', () => {
	it('passes a sibling, and at an end goes on into the next that can hold it', () => {
		expect(say(placeToMove(tree, 's1', 'down'))).toEqual(['c1', 's2', null]);
		expect(say(placeToMove(tree, 's2', 'down'))).toEqual(['c2', null, null]);
		expect(say(placeToMove(tree, 's3', 'up'))).toEqual(['c2', null, null]);
		expect(say(placeToMove(tree, 'c2', 'down'))).toEqual(['p2', null, 'c3']);
		expect(placeToMove(tree, 's1', 'up')).toBeNull();
		expect(placeToMove(tree, 'title', 'up')).toBeNull();
		expect(placeToMove(tree, 'none', 'up')).toBeNull();
	});

	it('goes in to the one above and out after its parent, where that is allowed', () => {
		expect(say(placeToMove(tree, 'p2', 'in'))).toEqual(['p1', 'c2', null]);
		expect(placeToMove(tree, 'c2', 'in')).toBeNull(); // a chapter in a chapter
		expect(say(placeToMove(tree, 's2', 'out'))).toEqual(['p1', 'c1', 'c2']);
		expect(say(placeToMove(tree, 'c1', 'out'))).toEqual([null, 'p1', 'p2']);
		expect(placeToMove(tree, 'p1', 'out')).toBeNull();
	});

	it('goes no deeper than the server takes', () => {
		const deep = [
			...Array.from({ length: MAX_DEPTH }, (_, i) => `part d${i}${i ? ` d${i - 1}` : ''}`),
			`part last d${MAX_DEPTH - 2}`
		];
		expect(placeToMove(treeOf(sections(...deep)), 'last', 'in')).toBeNull();
		const wide = sections('part a', 'part b a', 'part c a', 'scene d c');
		expect(say(placeToMove(treeOf(wide), 'c', 'in'), wide)).toEqual(['b', null, null]);
	});
});

describe('placeToDrop', () => {
	it('lands before, after or inside, by what holds what', () => {
		expect(say(placeToDrop(tree, 's3', 's1', 'before'))).toEqual(['c1', null, 's1']);
		expect(say(placeToDrop(tree, 's1', 's2', 'after'))).toEqual(['c1', 's2', null]);
		expect(say(placeToDrop(tree, 's1', 'c3', 'inside'))).toEqual(['c3', 's3', null]);
		expect(placeToDrop(tree, 'c1', 's3', 'after')).toBeNull();
		expect(placeToDrop(tree, 'c1', 'c3', 'inside')).toBeNull();
	});

	it('never puts a section into itself', () => {
		expect(placeToDrop(tree, 'p1', 'c1', 'before')).toBeNull();
		expect(placeToDrop(tree, 'p1', 'p1', 'inside')).toBeNull();
	});
});
