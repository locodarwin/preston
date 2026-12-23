// What a comment box offers after / and how a reference shows.
import { linkChoices } from '../../docs/mentions';
import { headingsIn, slugOf } from '../../mentions';
import { attachmentOf } from '../../attachmentUrl';
import { engine } from '../../sync/engine.svelte';
import { sectionName } from '../../book/names';
import type { LinkTarget } from '../../links';
import { pageTitle } from '../../pages';

/** Something `/section` or `/page` can refer to. */
export interface ReferenceChoice {
	id: string;
	title: string;
	href: string;
	where: string;
}

/** Where a comment box finds what slash commands refer to. */
export interface ReferenceSource {
	sections: (query: string) => ReferenceChoice[];
	pages: (query: string) => ReferenceChoice[];
	/** A page's headings, which a reference can go to. */
	headings: (pageId: string) => string[];
}

/** The sections and pages a comment can refer to. */
export function referenceSource(ws: string): ReferenceSource {
	const replica = () => engine.replica(ws);
	return {
		sections: (query: string) => linkChoices(replica(), query, 'section'),
		pages: (query: string) => linkChoices(replica(), query, 'page'),
		headings: (pageId: string) => headingsIn(replica()?.page(pageId)?.body)
	};
}

/** What a reference shows now, or undefined for what this person cannot open. */
export function referenceTitle(ws: string) {
	return (target: LinkTarget): string | undefined => {
		const replica = engine.replica(ws);
		if (target.kind === 'section') {
			const s = replica?.section(target.id);
			return s && sectionName(s);
		}
		const p = replica?.page(target.id);
		return p && pageTitle(p);
	};
}

/** A page's heading now, by the slug a link to a section of it ends with. */
export function referenceSection(ws: string) {
	return (pageId: string, slug: string): string | undefined =>
		headingsIn(engine.replica(ws)?.page(pageId)?.body).find((h) => slugOf(h) === slug);
}

/**
 * Which images a comment on a page shows: those of that page's own files,
 * in this library. Any other stays the words written.
 */
export function imageShows(ws: string, pageId: string) {
	return (src: string): boolean => {
		const a = attachmentOf(src);
		if (!a || a.ws !== ws) return false;
		return !!engine
			.replica(ws)
			?.pageAttachments(pageId)
			.some((f) => f.id === a.id);
	};
}
