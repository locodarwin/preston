// A project or a library from Daphne, its .daphne.zip: the sections of each book as notes, each
// under the one it is in. Daphne does not put its compendium or its notes in that file.
import type { SourceFile } from './archive';
import type { Pace } from './common';
import { Folder, type Source } from './folder';

/** What its front matter says that means something only there. */
const ITS_OWN = /^(?:kind|role|numbered|included|language|cover): .*\n/gm;

export async function readDaphne(files: SourceFile[], name: string, pace: Pace): Promise<Source> {
	const out = new Folder();
	for (const [i, f] of files.entries()) {
		await pace.step(i / files.length);
		if (/(?:^|\/)(?:daphne\.json|book\.json|README\.txt)$|(?:^|\/)data\/text\//.test(f.path))
			continue;
		if (!/\.md$/i.test(f.path) || /(?:^|\/)Files\//.test(f.path)) {
			out.files.push(f);
			continue;
		}
		const source = new TextDecoder().decode(await f.read(30 << 20));
		const front = /^---\n[\s\S]*?\n---\n/.exec(source)?.[0] ?? '';
		out.add(f.path, front.replace(ITS_OWN, '') + source.slice(front.length));
	}
	out.notices.add(
		'missing',
		'',
		'Daphne doesn’t put its compendium and notes in this file. Only the book’s own sections and files are in it.'
	);
	// A part's own words are in its folder, before those of its sections.
	return {
		name,
		files: out.files,
		// A subnotebook for each project, as a whole library's file has more than one.
		places: true,
		index: /(?:^|\/)(?:00 [^/]*|book)\.md$/,
		notices: out.notices
	};
}
