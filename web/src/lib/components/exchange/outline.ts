// What an import would make, as its preview shows it: the sections as a tree
// with their words counted, and how many there are of each kind.
import type { JSONContent } from '@tiptap/core';
import { sectionName } from '../../book/names';
import type { BookFile, BookSection, SectionKind } from '../../book/types';
import { countWords } from '../../export/text';

export interface OutlineRow {
	id: string;
	kind: SectionKind;
	name: string;
	/** Its first words, for one with no title. */
	start: string;
	/** Its own words and those of what is in it. */
	words: number;
	children: OutlineRow[];
}

export interface Outline {
	rows: OutlineRow[];
	/** "3 parts, 14 chapters, 74 scenes, 82,410 words". */
	summary: string;
	words: number;
}

/** Words in blocks after one another do not run together. */
function plain(node: JSONContent): string {
	if (node.type === 'text') return node.text ?? '';
	if (node.type === 'hardBreak') return ' ';
	const inside = (node.content ?? []).map(plain);
	return node.content?.[0]?.type === 'text' ? inside.join('') : inside.join(' ');
}

const START = 60;
function startOf(text: string): string {
	const line = text
		.slice(0, START * 3)
		.replace(/\s+/g, ' ')
		.trim();
	return line.length <= START ? line : `${line.slice(0, START).replace(/\s+\S*$/, '')}…`;
}

const say = (n: number, one: string) =>
	n ? [`${n.toLocaleString('en-US')} ${n === 1 ? one : `${one}s`}`] : [];

export function outlineOf(
	sections: BookSection[],
	files: BookFile[] = [],
	language?: string
): Outline {
	const kinds: Record<SectionKind, number> = { part: 0, chapter: 0, scene: 0, matter: 0 };
	// Numbered as they stand here: what they are added to numbers them again.
	const next = { part: 1, chapter: 1 };
	const walk = (s: BookSection): OutlineRow => {
		kinds[s.kind]++;
		const counts = s.numbered && !s.role && (s.kind === 'part' || s.kind === 'chapter');
		const number = counts ? next[s.kind as 'part' | 'chapter']++ : undefined;
		const text = plain(s.body);
		const children = s.children.map(walk);
		return {
			id: s.id,
			kind: s.kind,
			name: sectionName(s, number, language),
			start: s.title.trim() ? '' : startOf(text),
			words: countWords(text) + children.reduce((n, c) => n + c.words, 0),
			children
		};
	};
	const rows = sections.map(walk);
	const words = rows.reduce((n, r) => n + r.words, 0);
	const pictures = files.filter((f) => f.mime.startsWith('image/')).length;
	const summary = [
		...say(kinds.part, 'part'),
		...say(kinds.chapter, 'chapter'),
		...say(kinds.scene, 'scene'),
		...say(kinds.matter, 'other page'),
		...say(words, 'word'),
		...say(pictures, 'picture')
	].join(', ');
	return { rows, summary: summary || 'Nothing', words };
}
