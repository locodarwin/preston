import { describe, expect, it } from 'vitest';
import type { Page } from '../../sync/entities';
import { above, findPages, treeItems } from './pageList';

const page = (id: string, parentId: string | null = null, extra: Partial<Page> = {}): Page => ({
	id,
	projectId: 'p',
	unfiledBy: null,
	createdBy: 'u',
	createdAt: '2026-12-01T00:00:00Z',
	parentId,
	templateId: null,
	title: id,
	body: '',
	aliases: [],
	pictureId: null,
	sortKey: 'a0',
	deletedAt: null,
	lockedBy: null,
	lockedAt: null,
	...extra
});
const shown = (pages: Page[], open: string[]) =>
	treeItems(pages, (id) => open.includes(id)).map(
		(i) => `${'-'.repeat(i.depth)}${i.page.id} ${i.place}/${i.of} ${i.under}`
	);

const people = [
	page('People'),
	page('Voss', 'People'),
	page('Maren', 'Voss'),
	page('Anders', 'Voss'),
	page('Places')
];

describe('the tree', () => {
	it('leaves out what is under a page that is folded, and counts it', () => {
		expect(shown(people, [])).toEqual(['People 1/2 3', 'Places 2/2 0']);
		expect(shown(people, ['People'])).toEqual(['People 1/2 3', '-Voss 1/1 2', 'Places 2/2 0']);
		expect(shown(people, ['People', 'Voss'])).toEqual([
			'People 1/2 3',
			'-Voss 1/1 2',
			'--Maren 1/2 0',
			'--Anders 2/2 0',
			'Places 2/2 0'
		]);
	});

	it('shows every page, one whose parent is gone and two under each other too', () => {
		expect(shown([page('Lost', 'gone')], [])).toEqual(['Lost 1/1 0']);
		const pair = [page('a', 'b'), page('b', 'a')];
		expect(shown(pair, ['a', 'b']).map((s) => s.replace(/ .*/, ''))).toEqual(['a', '-b']);
		const byId = new Map(pair.map((p) => [p.id, p]));
		expect(above(byId, pair[0]).map((p) => p.id)).toEqual(['b']);
	});
});

describe('the search', () => {
	const pages = [
		page('The ice road', null, {
			body: 'Forty miles between [Stavnholm](/pages?page=1) and **Korrin**.'
		}),
		page('Maren Voss', null, { aliases: ['the Warden'] }),
		page('Korrin Light')
	];
	const found = (q: string) => findPages(pages, q).map((f) => f.page.title);

	it('finds titles first, then other names, then text', () => {
		expect(found('korrin')).toEqual(['Korrin Light', 'The ice road']);
		expect(found('warden')).toEqual(['Maren Voss']);
		expect(found('  ')).toEqual([]);
		// One without a title goes by its first line.
		expect(findPages([page('', null, { body: '# Paint colors\n\nBlue.' })], 'paint')).toHaveLength(
			1
		);
		expect(found('(')).toEqual(['The ice road']);
		expect(findPages(pages, 'forty')[0].text).toBe('Forty miles between Stavnholm and Korrin.');
	});
});

describe('two thousand pages', () => {
	const words = 'The tide was out and the ledger had been wet once and dried badly. '.repeat(40);
	const many = Array.from({ length: 2000 }, (_, i) =>
		page(`p${i}`, i < 20 ? null : `p${Math.floor(i / 5)}`, { title: `Page ${i}`, body: words })
	);
	const timed = (run: () => void) => {
		const start = performance.now();
		for (let i = 0; i < 5; i++) run();
		return (performance.now() - start) / 5;
	};

	it('are laid out and searched between two keystrokes', () => {
		expect(treeItems(many, () => true)).toHaveLength(2000);
		expect(timed(() => treeItems(many, () => true))).toBeLessThan(30);
		// Words that are nowhere: every page is read through.
		expect(timed(() => findPages(many, 'nowhere at all'))).toBeLessThan(100);
	});
});
