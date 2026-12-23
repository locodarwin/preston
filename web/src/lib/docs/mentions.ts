// The `[[` menu: typing `[[` in a document offers
// pages to link to, or a new one under this, and
// narrows them as more is typed.
import type { Editor } from '@tiptap/core';
import { pageHref, pageTitle, whereIs } from '../pages';
import type { Replica } from '../sync/replica.svelte';

/** A page a link can point at. */
export interface LinkChoice {
	id: string;
	title: string;
	href: string;
	/** Where it is: a project's name, or Unfiled. */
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

/** The pages a query finds, best first, a page by its other names too. */
export function linkChoices(
	replica: Replica | undefined,
	query: string,
	/** The document's own page, which it does not link to. */
	except = '',
	most = 8
): LinkChoice[] {
	if (!replica) return [];
	const q = query.trim().toLowerCase();
	return replica
		.allPages()
		.filter((page) => page.id !== except)
		.map((page) => {
			const title = pageTitle(page);
			const ranks = [title, ...page.aliases].map((n) => rank(n, q)).filter((r) => r !== null);
			return { page, title, r: ranks.length ? Math.min(...ranks) : null };
		})
		.filter((x) => x.r !== null)
		.sort((a, b) => a.r! - b.r! || a.title.localeCompare(b.title))
		.slice(0, most)
		.map(({ page, title }) => ({
			id: page.id,
			title,
			href: pageHref(page),
			where: whereIs(replica, page)
		}));
}
