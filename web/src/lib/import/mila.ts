// The wikis in a JSON export from Mila: the workspace's and each project's, a subnotebook each.
// Pages are Markdown as this app writes it, and their drawings are of the same shapes.
import type { SourceFile } from './archive';
import { ImportError, type Pace } from './common';
import type { ImportedDrawing } from './details';
import { addressOf, Folder, type Source } from './folder';

interface Row {
	entity: string;
	id: string;
	fields: Record<string, unknown>;
}
const str = (v: unknown) => (typeof v === 'string' ? v : '');

export async function readMila(files: SourceFile[], pace: Pace): Promise<Source> {
	const json = async (name: string) => {
		try {
			const f = files.find((x) => x.path === name)!;
			return JSON.parse(new TextDecoder().decode(await f.read(300 << 20)));
		} catch (err) {
			if (err instanceof SyntaxError) throw new ImportError('That export from Mila is damaged.');
			throw err;
		}
	};
	const about = await json('manifest.json');
	if (about?.format !== 'mila-export') throw new ImportError('That is no export from Mila.');
	const given: unknown = (await json('workspace.json'))?.rows;
	const all: Row[] = (Array.isArray(given) ? given : []).filter(
		(r: Row) => r && typeof r.id === 'string' && r.fields && r.fields.deleted_at == null
	);
	const of = (entity: string) =>
		all
			.filter((r) => r.entity === entity)
			.sort((a, b) => (str(a.fields.sort_key) < str(b.fields.sort_key) ? -1 : 1));
	const out = new Folder();
	const pages = of('page');
	if (!pages.length)
		throw new ImportError(
			'There are no wiki pages in that export. Tasks can’t be imported as notes.'
		);
	const byId = new Map(pages.map((p) => [p.id, p]));
	const projects = new Map(of('project').map((p) => [p.id, str(p.fields.name)]));
	const name = str(about.workspace?.name) || 'Mila';

	const places = new Map<string, string>();
	const placeOf = (page: Row) => {
		const id = str(page.fields.project_id);
		if (!places.has(id)) places.set(id, out.free('', projects.get(id) || name, ''));
		return places.get(id)!;
	};
	const paths = new Map<string, string>();
	let order = 0;
	const pathOf = (page: Row, deep = 0): string => {
		const had = paths.get(page.id);
		if (had) return had;
		paths.set(page.id, `${placeOf(page)}/loop.md`);
		const above = deep < 60 ? byId.get(str(page.fields.parent_id)) : undefined;
		const dir = above ? pathOf(above, deep + 1).replace(/\.md$/, '') : placeOf(page);
		// Numbered, so that they stay in the order they had.
		const at = String(++order).padStart(5, '0');
		const path = out.free(dir, `${at} ${str(page.fields.title)}`, '.md');
		paths.set(page.id, path);
		return path;
	};
	for (const p of pages) pathOf(p);

	const kept = new Map(
		files.flatMap((f) => {
			const [dir, id] = f.path.split('/');
			return dir === 'attachments' ? [[id, f] as const] : [];
		})
	);
	const held = new Map<string, string>();
	const heldBy = new Map<string, string[]>();
	for (const a of of('page_attachment')) {
		const file = kept.get(a.id);
		const page = paths.get(str(a.fields.page_id));
		if (!file || !page) continue;
		const [, stem, end] = /^(.*?)(\.\w{1,8})?$/s.exec(str(a.fields.filename))!;
		const at = out.free(page.replace(/\.md$/, '.files'), stem, end ?? '');
		held.set(a.id, out.add(at, file.read, file.size));
		heldBy.set(page, [...(heldBy.get(page) ?? []), at]);
	}
	const drawings: ImportedDrawing[] = of('page_drawing').map((d) => ({
		id: d.id,
		fields: d.fields,
		shapes: [],
		pictures: new Map()
	}));
	const byDrawing = new Map(drawings.map((d) => [d.id, d]));
	for (const s of of('drawing_shape')) {
		const d = byDrawing.get(str(s.fields.drawing_id));
		d?.shapes.push({ id: s.id, fields: s.fields });
		const image = held.get(str(s.fields.image_id));
		if (image) d?.pictures.set(str(s.fields.image_id), image);
	}
	for (const [i, p] of pages.entries()) {
		await pace.step(i / pages.length);
		const path = paths.get(p.id)!;
		const body = str(p.fields.body)
			.replace(
				/^<!-- mila:drawing ([0-9a-f-]{36})[^>]*-->[ \t]*(?:\n!\[[^\n]*)?$/gm,
				(_, id: string) => (byDrawing.has(id) ? `[Drawing](import-drawing:${id})` : '')
			)
			// Lists of tasks and charts of them, which stay as the names they had.
			.replace(
				/^<!-- mila:(?:view|report) [^>]*-->[ \t]*(?:\n\[([^\n]*)\]\([^\n]*)?$/gm,
				(_, called = '') => {
					out.notices.add(
						'changed',
						str(p.fields.title),
						'Views and charts of tasks are now only their names.'
					);
					return called;
				}
			)
			.replaceAll('<!-- mila:', '<!-- preston:')
			.replace(
				/(\]\(<?)(?:https?:\/\/[^/\s)]{1,200})?\/[^\s)>]{0,200}?\/([0-9a-zA-Z-]{20,40})\/file[^\s)>]*/g,
				(all, open: string, id: string) => (held.has(id) ? open + addressOf(held.get(id)!) : all)
			)
			.replace(
				/(\]\(<?)(?:https?:\/\/[^/\s)]{1,200})?\/[^\s)>]{0,200}?[?&]page=([0-9a-f-]{36})(#[^\s)>]*)?[^\s)>]*/g,
				(all, open: string, id: string, at = '') =>
					paths.has(id) ? open + addressOf(paths.get(id)!) + at : all
			);
		out.add(path, body);
		out.about.set(path, { title: str(p.fields.title), attached: heldBy.get(path) });
	}
	out.notices.add(
		'left-out',
		'',
		'Tasks stay in Mila: only its wikis are imported.',
		of('task').length ? 1 : 0
	);
	out.notices.add(
		'left-out',
		'',
		'Comments on wiki pages were left out.',
		of('page_comment').length
	);
	return {
		name,
		files: out.files,
		about: out.about,
		places: true,
		named: true,
		notices: out.notices,
		drawings
	};
}
