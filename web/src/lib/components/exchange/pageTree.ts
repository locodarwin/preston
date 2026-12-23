// Imported pages as a tree for their preview.
import type { DetailedPages } from '../../import/details';
import type { ImportedPages } from '../../import/types';

export interface PageRow {
	path: string;
	title: string;
	children: PageRow[];
}

/** The pages under one another. One whose parent did not come along is at the top. */
export function pageTree({ pages }: Pick<ImportedPages, 'pages'>): PageRow[] {
	const rows = new Map(
		pages.map((p) => [p.path, { path: p.path, title: p.title, children: [] as PageRow[] }])
	);
	const parentOf = new Map(pages.map((p) => [p.path, p.parent]));
	/** Whether going up from a page comes back to it. */
	const loops = (path: string) => {
		const seen = new Set<string>();
		for (let at: string | null | undefined = path; at; at = parentOf.get(at)) {
			if (seen.has(at)) return true;
			seen.add(at);
		}
		return false;
	};
	const top: PageRow[] = [];
	for (const p of pages) {
		const parent = p.parent === null || loops(p.path) ? undefined : rows.get(p.parent);
		(parent?.children ?? top).push(rows.get(p.path)!);
	}
	return top;
}

const say = (n: number, one: string) =>
	n ? [`${n.toLocaleString('en-US')} ${n === 1 ? one : `${one}s`}`] : [];

/** "120 notes, 14 pictures, 2 other files, 9 planned notes". */
export function pagesSummary({ pages, files, planned, templates = [] }: DetailedPages): string {
	const pictures = files.filter((f) => f.mime.startsWith('image/')).length;
	return (
		[
			...say(pages.length, 'note'),
			...say(pictures, 'picture'),
			...say(files.length - pictures, 'other file'),
			...say(templates.length, 'template'),
			...say(planned.length, 'planned note')
		].join(', ') || 'Nothing'
	);
}
