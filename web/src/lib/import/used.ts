// Which of an import's files its text uses.
import type { JSONContent } from '@tiptap/core';
import type { BookFile, BookSection } from '../book/types';

/** The files the sections use: the picture of a cover that was left out is not one. */
export function usedFiles(sections: BookSection[], files: BookFile[]): BookFile[] {
	const used = new Set<string>();
	const look = (n: JSONContent) => {
		for (const at of [n.attrs?.src, ...(n.marks ?? []).map((m) => m.attrs?.href)])
			if (typeof at === 'string' && at.startsWith('import:')) used.add(at.slice(7));
		n.content?.forEach(look);
	};
	const walk = (list: BookSection[]) =>
		list.forEach((s) => {
			look(s.body);
			walk(s.children);
		});
	if (files.length) walk(sections);
	return files.filter((f) => used.has(f.name));
}
