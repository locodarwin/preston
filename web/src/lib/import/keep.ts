// Google Keep, from Google Takeout: a .json file for each note, and its pictures beside it.
import type { SourceFile } from './archive';
import type { Pace } from './common';
import { timeOf } from './details';
import { addressOf, escapeHtml, Folder, type Source } from './folder';

interface KeepNote {
	title?: unknown;
	textContent?: unknown;
	textContentHtml?: unknown;
	listContent?: unknown;
	isTrashed?: unknown;
	isPinned?: unknown;
	isArchived?: unknown;
	labels?: unknown;
	attachments?: unknown;
	annotations?: unknown;
	createdTimestampUsec?: unknown;
	userEditedTimestampUsec?: unknown;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const list = (v: unknown): Record<string, unknown>[] =>
	Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : [];
const time = (v: unknown) => (Number(v) > 0 ? timeOf(Number(v) / 1000) : undefined);

export const isKeep = (v: unknown): v is KeepNote =>
	!!v &&
	typeof v === 'object' &&
	('textContent' in v || 'listContent' in v || 'attachments' in v) &&
	('userEditedTimestampUsec' in v || 'isTrashed' in v);

export async function readKeep(files: SourceFile[], pace: Pace): Promise<Source> {
	const out = new Folder();
	const byName = new Map(files.map((f) => [f.path.split('/').pop()!.toLowerCase(), f]));
	/** Takeout names a .jpg as .jpeg in the note, and the other way around. */
	const fileOf = (name: string) => {
		const key = name.toLowerCase();
		const stem = key.replace(/\.\w+$/, '');
		return (
			byName.get(key) ??
			['.jpg', '.jpeg', '.png', '.gif', '.webp', '.3gp', '.amr', '.aac']
				.map((e) => byName.get(stem + e))
				.find(Boolean)
		);
	};
	const texts = files.filter((f) => /\.json$/i.test(f.path));
	for (const [i, f] of texts.entries()) {
		await pace.step(i / texts.length);
		let note: unknown;
		try {
			note = JSON.parse(new TextDecoder().decode(await f.read(20 << 20)));
		} catch (err) {
			if (!(err instanceof SyntaxError)) throw err;
		}
		if (!isKeep(note)) continue;
		if (note.isTrashed === true) {
			out.notices.add('left-out', '', 'Notes in Keep’s trash were left out.');
			continue;
		}
		const title = str(note.title).trim();
		let body = str(note.textContentHtml);
		if (!body)
			body = str(note.textContent)
				.split('\n')
				.map((l) => `<p>${escapeHtml(l)}</p>`)
				.join('');
		const items = list(note.listContent).map(
			(x) =>
				`<li><input type="checkbox"${x.isChecked === true ? ' checked' : ''}>${escapeHtml(str(x.text))}</li>`
		);
		if (items.length) body += `<ul>${items.join('')}</ul>`;
		for (const a of list(note.annotations)) {
			const url = str(a.url);
			if (url && !body.includes(escapeHtml(url)) && !body.includes(url))
				body += `<p><a href="${escapeHtml(url)}">${escapeHtml(str(a.title) || url)}</a></p>`;
		}
		const path = out.free(
			'',
			title ||
				f.path
					.split('/')
					.pop()!
					.replace(/\.json$/i, ''),
			'.html'
		);
		const attached: string[] = [];
		for (const a of list(note.attachments)) {
			const name = str(a.filePath).split('/').pop()!;
			const file = fileOf(name);
			if (!file) {
				out.notices.add('missing', title, 'A picture or recording of it was not in the export.');
				continue;
			}
			const own = file.path.split('/').pop()!;
			const at = out.free(
				path.replace(/\.html$/, '.files'),
				own.replace(/\.\w+$/, ''),
				/\.\w+$/.exec(own)?.[0] ?? ''
			);
			out.add(at, file.read, file.size);
			if (str(a.mimetype).startsWith('image/')) body += `<p><img src="${addressOf(at)}"></p>`;
			else attached.push(at);
		}
		out.add(path, body);
		out.about.set(path, {
			title,
			tags: list(note.labels).map((l) => str(l.name)),
			made: time(note.createdTimestampUsec) ?? time(note.userEditedTimestampUsec),
			changed: time(note.userEditedTimestampUsec),
			pinned: note.isPinned === true,
			archived: note.isArchived === true,
			attached
		});
	}
	return {
		name: 'Google Keep',
		files: out.files,
		about: out.about,
		named: true,
		notices: out.notices
	};
}
