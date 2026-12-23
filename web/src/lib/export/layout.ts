// Where each section's file goes in a folder of Markdown: numbered in reading
// order, a section with others in it as a folder with its own words first.
// An export to a folder, a book file and the desktop app's Markdown folder
// all lay a book out this way.
import { NamesInFolder, safeName } from './names';

export interface InFolder<N> {
	node: N;
	/** With / between folders and nothing before the first. */
	path: string;
	/** How many folders it is in. */
	depth: number;
}

/** A title as part of a path: short, so that six folders deep still opens on Windows. */
export const shortName = (title: string): string => safeName([...title].slice(0, 40).join(''));

export function sectionPaths<N extends { children: N[] }>(
	tree: N[],
	titleOf: (node: N) => string
): InFolder<N>[] {
	const out: InFolder<N>[] = [];
	const walk = (nodes: N[], path: string, depth: number) => {
		const names = new NamesInFolder();
		const digits = Math.max(2, String(nodes.length).length);
		for (const [i, node] of nodes.entries()) {
			const title = shortName(titleOf(node));
			const name = `${String(i + 1).padStart(digits, '0')} ${title}`;
			if (!node.children.length) {
				out.push({ node, path: `${path}${names.take(name, '.md')}`, depth });
				continue;
			}
			const inside = `${path}${names.take(name)}/`;
			out.push({ node, path: `${inside}${'0'.repeat(digits)} ${title}.md`, depth: depth + 1 });
			walk(node.children, inside, depth + 1);
		}
	};
	walk(tree, '', 0);
	return out;
}

/** The address of one file from another, as a link in Markdown writes it. */
export function addressFrom(from: string, to: string): string {
	const a = from.split('/').slice(0, -1);
	const b = to.split('/');
	let same = 0;
	while (same < a.length && same < b.length - 1 && a[same] === b[same]) same++;
	return [...a.slice(same).map(() => '..'), ...b.slice(same)]
		.map((s) =>
			encodeURIComponent(s).replace(
				/[!'()*]/g,
				(c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
			)
		)
		.join('/');
}
