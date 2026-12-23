// One section as a Markdown file, for people and other programs: a few lines
// that say what it is, then its text, with pictures and links to other
// sections pointed at their files.
import type { JSONContent } from '@tiptap/core';
import { cleanBody, type Block } from '../export/body';
import { Notices } from '../export/job';
import { placeImages, sectionMatter, writeBlocks } from '../export/markdown';
import { linkTarget } from '../links';
import type { Section } from '../sync/entities';

export interface Around {
	/** Where a picture is from this file, null when there is none, or what is said in its place. */
	picture: (src: string) => Promise<string | null | { said: string }>;
	/** Where another section's file is from this one, or null when it has none here. */
	section: (id: string) => string | null;
}

/** Links between sections pointed at their files; one to anywhere else in the app is text. */
function placeLinks(node: JSONContent, section: Around['section']): JSONContent {
	const out = { ...node };
	if (node.marks)
		out.marks = node.marks.flatMap((m) => {
			const href = m.type === 'link' ? String(m.attrs?.href ?? '') : '';
			if (!href.startsWith('/')) return [m];
			const to = linkTarget(href, 'http://preston.invalid');
			const file = to?.kind === 'section' ? section(to.id) : null;
			return file ? [{ ...m, attrs: { ...m.attrs, href: file } }] : [];
		});
	if (node.content) out.content = node.content.map((c) => placeLinks(c, section));
	return out;
}

export async function sectionFile(
	section: Section,
	doc: JSONContent,
	around: Around
): Promise<string> {
	// What Markdown can't say is not news here: the book file has it as well,
	// and the folder says so of itself.
	const blocks = cleanBody(doc, { notices: new Notices(), where: '', appLinks: true });
	const placed = await placeImages(blocks, around.picture);
	const text = writeBlocks(
		placeLinks({ type: 'doc', content: placed as JSONContent[] }, around.section).content as Block[]
	);
	return `${sectionMatter(section)}${text ? `\n${text}\n` : ''}`;
}
