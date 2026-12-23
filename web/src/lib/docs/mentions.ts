// The `[[` menu: typing `[[` in a document offers
// pages and sections to link to, or a new subpage, and
// narrows them as more is typed.
import type { Editor } from '@tiptap/core';
import { sectionName } from '../book/names';
import { sectionHref } from '../links';
import { pageHref, pageTitle, whereIs } from '../pages';
import type { Replica } from '../sync/replica.svelte';

/** Something a link can point at. */
export interface LinkChoice {
	kind: 'page' | 'section';
	id: string;
	title: string;
	href: string;
	/** Where it is: the page's bible or notes, or the section's project. */
	where: string;
}

/**
 * The `[[` being typed before the caret, with what follows it so far: the
 * menu is open while this is found. from and to are the positions the
 * link replaces.
 */
export function linkAt(editor: Editor): { query: string; from: number; to: number } | null {
	const { selection } = editor.state;
	if (!selection.empty) return null;
	const $from = selection.$from;
	if (!$from.parent.isTextblock || $from.parent.type.name === 'codeBlock') return null;
	const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '￼');
	const m = /\[\[([^[\]\n￼]{0,60})$/.exec(before);
	if (!m) return null;
	return { query: m[1], from: $from.pos - m[0].length, to: $from.pos };
}

/** How well a title answers a query: lower is better, null for not at all. */
function rank(title: string, q: string): number | null {
	const t = title.toLowerCase();
	if (!q) return 2;
	if (t.startsWith(q)) return 0;
	if (t.split(/\s+/).some((w) => w.startsWith(q))) return 1;
	return t.includes(q) ? 2 : null;
}

/** The pages and sections a query finds, best first, a page by its other names too. At most six of each. */
export function linkChoices(
	replica: Replica | undefined,
	query: string,
	only?: LinkChoice['kind'],
	/** The document's own page or section, which it does not link to. */
	except = ''
): LinkChoice[] {
	if (!replica) return [];
	const q = query.trim().toLowerCase();
	const best = <T extends { id: string }>(items: T[], names: (item: T) => string[]) =>
		items
			.filter((item) => item.id !== except)
			.map((item) => {
				const all = names(item);
				const ranks = all.map((n) => rank(n, q)).filter((r) => r !== null);
				return { item, title: all[0], r: ranks.length ? Math.min(...ranks) : null };
			})
			.filter((x) => x.r !== null)
			.sort((a, b) => a.r! - b.r! || a.title.localeCompare(b.title))
			.slice(0, 6);
	const pages =
		only === 'section' ? [] : best(replica.allPages(), (p) => [pageTitle(p), ...p.aliases]);
	const sections = only === 'page' ? [] : best(replica.allSections(), (s) => [sectionName(s)]);
	return [
		...pages.map(({ item, title }): LinkChoice => ({
			kind: 'page',
			id: item.id,
			title,
			href: pageHref(item),
			where: whereIs(replica, item)
		})),
		...sections.map(({ item, title }): LinkChoice => ({
			kind: 'section',
			id: item.id,
			title,
			href: sectionHref(item),
			where: replica.project(item.projectId)?.name ?? ''
		}))
	];
}
