import { describe, expect, it } from 'vitest';
import type { Note } from '../../sync/entities';
import { above, findNotes, treeItems } from './noteList';

const note = (id: string, parentId: string | null = null, extra: Partial<Note> = {}): Note => ({
	id,
	subnotebookId: 'p',
	unfiledBy: null,
	createdBy: 'u',
	createdAt: '2026-12-01T00:00:00Z',
	parentId,
	templateId: null,
	day: null,
	title: id,
	body: '',
	aliases: [],
	tags: [],
	pictureId: null,
	icon: '',
	pinnedAt: null,
	archivedAt: null,
	sortKey: 'a0',
	deletedAt: null,
	lockedBy: null,
	lockedAt: null,
	...extra
});
const shown = (notes: Note[], open: string[]) =>
	treeItems(notes, (id) => open.includes(id)).map(
		(i) => `${'-'.repeat(i.depth)}${i.note.id} ${i.place}/${i.of} ${i.under}`
	);

const people = [
	note('People'),
	note('Voss', 'People'),
	note('Maren', 'Voss'),
	note('Anders', 'Voss'),
	note('Places')
];

describe('the tree', () => {
	it('leaves out what is under a note that is folded, and counts it', () => {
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

	it('shows every note, one whose parent is gone and two under each other too', () => {
		expect(shown([note('Lost', 'gone')], [])).toEqual(['Lost 1/1 0']);
		const pair = [note('a', 'b'), note('b', 'a')];
		expect(shown(pair, ['a', 'b']).map((s) => s.replace(/ .*/, ''))).toEqual(['a', '-b']);
		const byId = new Map(pair.map((p) => [p.id, p]));
		expect(above(byId, pair[0]).map((p) => p.id)).toEqual(['b']);
	});
});

describe('the search', () => {
	const notes = [
		note('The ice road', null, {
			body: 'Forty miles between [Stavnholm](/notes?note=1) and **Korrin**.'
		}),
		note('Maren Voss', null, { aliases: ['the Warden'] }),
		note('Korrin Light')
	];
	const found = (q: string) => findNotes(notes, q).map((f) => f.note.title);

	it('finds titles first, then other names, then text', () => {
		expect(found('korrin')).toEqual(['Korrin Light', 'The ice road']);
		expect(found('warden')).toEqual(['Maren Voss']);
		expect(found('  ')).toEqual([]);
		// One without a title goes by its first line.
		expect(findNotes([note('', null, { body: '# Paint colors\n\nBlue.' })], 'paint')).toHaveLength(
			1
		);
		expect(found('(')).toEqual(['The ice road']);
		expect(findNotes(notes, 'forty')[0].text).toBe('Forty miles between Stavnholm and Korrin.');
	});
});

describe('two thousand notes', () => {
	const words = 'The tide was out and the ledger had been wet once and dried badly. '.repeat(40);
	const many = Array.from({ length: 2000 }, (_, i) =>
		note(`p${i}`, i < 20 ? null : `p${Math.floor(i / 5)}`, { title: `Note ${i}`, body: words })
	);
	const timed = (run: () => void) => {
		const start = performance.now();
		for (let i = 0; i < 5; i++) run();
		return (performance.now() - start) / 5;
	};

	it('are laid out and searched between two keystrokes', () => {
		expect(treeItems(many, () => true)).toHaveLength(2000);
		expect(timed(() => treeItems(many, () => true))).toBeLessThan(30);
		// Words that are nowhere: every note is read through.
		expect(timed(() => findNotes(many, 'nowhere at all'))).toBeLessThan(100);
	});
});
