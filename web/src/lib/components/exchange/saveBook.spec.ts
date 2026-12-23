// A book saved into a library's rows, and read back out of them.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JSONContent } from '@tiptap/core';
import type { BookSection, ImportedBook } from '../../book/types';
import { body, everything, fullBook, p, png, section } from '../../export/testBook';
import { place } from '../../manuscript/outline';
import { chooseSections } from '../../export/order';
import { Notices } from '../../export/job';
import { local } from '../../sync/db';
import { createProject, createSection, restoreSection } from '../../sync/data';
import { engine } from '../../sync/engine.svelte';
import { bookOfProject, textOfRows } from './projectBook';
import { rowsOfText } from './sectionDocs';
import { keysBetween, saveBook, type Destination } from './saveBook';

const ws = 'w';
const replica = () => engine.replica(ws)!;
const novel: Destination = { kind: 'new', fields: { name: 'The Lamp Keepers', type: 'novel' } };
const imported = (sections: BookSection[], more: Partial<ImportedBook> = {}): ImportedBook => ({
	title: 'The Lamp Keepers',
	author: 'Wren Aldous',
	sections,
	files: [],
	notices: [],
	...more
});
/** What is left out of the book is read as a heading alone. */
const read = (list: BookSection[]) => list.map((s) => (s.included ? s : { ...s, children: [] }));
const shape = (list: BookSection[]): unknown[] =>
	read(list).map((s) => [s.kind, s.role, s.title, s.numbered, s.included, shape(s.children)]);
const words = (list: BookSection[]): string[] =>
	list.flatMap((s) =>
		s.included
			? [
					JSON.stringify(s.body)
						.match(/"text":"[^"]*"/g)
						?.join() ?? '',
					...words(s.children)
				]
			: []
	);
const titles = (id: string) =>
	replica()
		.sections(id)
		.map((s) => s.title);

beforeEach(() => void engine.sample(ws, []));
afterEach(() => {
	engine.dropSample(ws);
	vi.restoreAllMocks();
});

describe('a saved import', () => {
	it('is a project that reads back as the same book', async () => {
		const { sections } = fullBook();
		sections.push(section('chapter', 'All of it', { body: everything() }));
		const seen: number[] = [];
		const saved = await saveBook(ws, imported(sections), novel, {
			onProgress: (f) => seen.push(f)
		});
		const book = await bookOfProject(ws, saved.projectId);
		expect(book.title).toBe('The Lamp Keepers');
		expect(shape(book.sections)).toEqual(shape(sections));
		expect(words(book.sections).length).toBeGreaterThan(5);
		expect(replica().section(saved.sectionId!)!.title).toBe(sections[0].title);
		expect(seen.at(-1)).toBe(1);
	});

	it('keeps every word and mark', async () => {
		const { projectId } = await saveBook(
			ws,
			imported([section('chapter', 'All of it', { body: everything() })]),
			novel
		);
		const [back] = (await bookOfProject(ws, projectId)).sections;
		const plain = (n: JSONContent): string => n.text ?? (n.content ?? []).map(plain).join('|');
		// Pictures were from elsewhere, so nothing in them came with the import.
		expect(plain(back.body)).toBe(plain(everything()));
	});

	it('is undone in one step, and comes back whole from the trash', async () => {
		const sections = [section('chapter', 'One', { children: [section('scene', 'Dawn')] })];
		const saved = await saveBook(ws, imported(sections), novel);
		expect(replica().projects()).toHaveLength(1);
		await saved.undo();
		expect(replica().projects()).toHaveLength(0);
		await engine.mutate(ws, 'project', saved.projectId, { deleted_at: null });
		expect(titles(saved.projectId).sort()).toEqual(['Dawn', 'One']);
	});

	it('goes into a project before its last pages, in order', async () => {
		const id = await createProject(ws, { name: 'Book', type: 'novel' }, { empty: true });
		await createSection(ws, id, { kind: 'chapter', title: 'Here already' });
		await createSection(ws, id, { kind: 'matter', role: 'about-author', title: 'About' });
		const chapters = Array.from({ length: 60 }, (_, i) =>
			section('chapter', `New ${i}`, {
				children: [section('scene', `Scene ${i}`, { body: body(p(`Words ${i}.`)) })]
			})
		);
		const saved = await saveBook(ws, imported(chapters), { kind: 'add', projectId: id });
		const all = () => replica().sections(id);
		const top = () =>
			all()
				.filter((s) => !s.parentId)
				.map((s) => s.title);
		expect(top()).toEqual(['Here already', ...chapters.map((c) => c.title), 'About']);
		expect(Math.max(...all().map((s) => s.sortKey.length))).toBeLessThan(6);
		await saved.undo();
		expect(top()).toEqual(['Here already', 'About']);
	});

	it('undone, comes back a chapter at a time with its scenes', async () => {
		let n = 0;
		vi.spyOn(Date.prototype, 'toISOString').mockImplementation(
			() => `2027-01-01T00:00:00.${String(n++).padStart(3, '0')}Z`
		);
		const id = await createProject(ws, { name: 'Book', type: 'novel' }, { empty: true });
		const chapter = section('chapter', 'One', { children: [section('scene', 'Dawn')] });
		const saved = await saveBook(ws, imported([chapter]), { kind: 'add', projectId: id });
		await saved.undo();
		await restoreSection(ws, saved.sectionId!);
		expect(titles(id).sort()).toEqual(['Dawn', 'One']);
	});

	it('leaves nothing behind when it is stopped', async () => {
		const stop = new AbortController();
		const text = body(...Array.from({ length: 60 }, () => p('Some words.')));
		const many = Array.from({ length: 400 }, () => section('chapter', 'C', { body: text }));
		await expect(
			saveBook(ws, imported(many), novel, {
				signal: stop.signal,
				onProgress: () => stop.abort(new Error('Stopped.'))
			})
		).rejects.toThrow('Stopped.');
		expect(replica().projects()).toHaveLength(0);
		expect(replica().allSections()).toHaveLength(0);
	});

	it('keeps its pictures, and says which it could not', async () => {
		const picture = (name: string) => ({
			type: 'image',
			attrs: { src: `import:${name}`, alt: name }
		});
		const files = [
			{ name: 'map.png', mime: 'image/png', bytes: png(40, 30) },
			{ name: 'old.svg', mime: 'image/svg+xml', bytes: new TextEncoder().encode('<svg/>') }
		];
		const page = {
			type: 'doc',
			content: [{ type: 'paragraph', content: [picture('map.png'), picture('old.svg')] }]
		};
		const saved = await saveBook(
			ws,
			imported([section('chapter', 'One', { body: page })], { files }),
			novel
		);
		expect(saved.notices).toMatchObject([{ kind: 'left-out', where: 'old.svg' }]);
		expect(await local.pictures.toArray()).toMatchObject([
			{ ws, project: saved.projectId, name: 'map.png' }
		]);
		const book = await bookOfProject(ws, saved.projectId);
		const src = JSON.stringify(book.sections[0].body).match(/\/api\/[^"]*/g)!;
		expect(src).toHaveLength(1);
		expect((await book.image(src[0]))!.bytes).toEqual(files[0].bytes);
		// Another library's is not read, even from this device.
		expect(await book.image(src[0].replace(`/${ws}/`, '/other/'))).toBeNull();
		// In the trash with its project, it still has its picture.
		await saved.undo();
		expect(await local.pictures.toArray()).toMatchObject([{ name: 'map.png' }]);
	});

	it.each([
		['its own', (undo: () => Promise<unknown>) => undo()],
		['the app’s', () => engine.undo()]
	])(
		'undone with %s undo, takes the pictures it put in a project to the trash',
		async (_, undo) => {
			await local.pictures.clear();
			const projectId = await createProject(ws, { name: 'Old', type: 'novel' });
			const image = { type: 'image', attrs: { src: 'import:map.png' } };
			const saved = await saveBook(
				ws,
				imported(
					[
						section('chapter', 'One', {
							body: { type: 'doc', content: [{ type: 'paragraph', content: [image] }] }
						})
					],
					{ files: [{ name: 'map.png', mime: 'image/png', bytes: png(40, 30) }] }
				),
				{ kind: 'add', projectId }
			);
			await undo(saved.undo);
			const at = replica().section(saved.sectionId!)!.deletedAt;
			expect(at).toBeTruthy();
			expect(await local.pictures.toArray()).toMatchObject([{ name: 'map.png', trash: at }]);
		}
	);

	it('is refused for a project that can’t be changed', async () => {
		const id = await createProject(ws, { name: 'Book', type: 'novel' }, { empty: true });
		await engine.mutate(ws, 'project', id, { archived_at: '2027-01-01T00:00:00Z' });
		await expect(
			saveBook(ws, imported([section('scene', 'S')]), { kind: 'add', projectId: id })
		).rejects.toThrow('can’t be changed');
	});
});

describe('the text of a section in rows', () => {
	it('is the same in one row or in many, whatever their order', () => {
		const one = rowsOfText(everything());
		const many = rowsOfText(everything(), 200);
		expect(one).toHaveLength(1);
		expect(many.length).toBeGreaterThan(3);
		const back = (rows: string[]) =>
			textOfRows(rows.map((data, i) => ({ id: String(i), values: { data } })));
		expect(back(many)).toEqual(back(one));
		expect(back([...many].reverse())).toEqual(back(one));
		expect(rowsOfText(body(p()))).toEqual([]);
	});

	it('is read past a row that is damaged', () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const [data] = rowsOfText(body(p('Kept.')));
		const rows = ['AAAA', data].map((d, i) => ({ id: String(i), values: { data: d } }));
		expect(JSON.stringify(textOfRows(rows))).toContain('Kept.');
	});
});

describe('order and numbers', () => {
	it('makes many keys between two, in order', () => {
		for (const [a, b] of [
			[null, null],
			['a1', null],
			['a1', 'a2'],
			[null, 'a0']
		] as const) {
			const keys = keysBetween(a, b, 300);
			expect(new Set(keys).size).toBe(300);
			expect([...keys].sort()).toEqual(keys);
			expect(a === null || keys[0] > a).toBe(true);
			expect(b === null || keys[299] < b).toBe(true);
		}
	});

	it('numbers chapters and parts as the manuscript page does', async () => {
		const chapter = (title: string, more: Partial<BookSection> = {}) =>
			section('chapter', title, { body: body(p('Text.')), ...more });
		const sections = [
			chapter('Before', { numbered: false, role: 'prologue' }),
			section('part', 'First', {
				children: [
					chapter('A'),
					chapter('Out', { included: false }),
					chapter('Rest', { role: 'interlude' }),
					chapter('B')
				]
			}),
			chapter('Between'),
			section('part', 'Left out', { included: false, children: [chapter('Hidden')] }),
			section('part', 'Second', {
				children: [
					chapter('C', { numbered: false }),
					section('part', 'Inner', { children: [chapter('D')] })
				]
			}),
			section('part', 'Third', { children: [chapter('E')] })
		];
		const { projectId } = await saveBook(ws, imported(sections), novel);
		const page = place(replica().sections(projectId))
			.filter((x) => !x.excluded)
			.map((x) => [x.row.title, x.number]);
		const file: [string, number | null][] = [];
		const walk = (list: ReturnType<typeof chooseSections>) =>
			list.forEach((c) => {
				file.push([c.section.title, c.number]);
				walk(c.children);
			});
		walk(chooseSections(await bookOfProject(ws, projectId), {}, new Notices()));
		expect(file).toEqual(page);
		const of = Object.fromEntries(file);
		expect([of.E, of.Third, of.Rest]).toEqual([5, 4, null]);
	});
});
