// Joplin's own export: a .jex file, which is a tar, or a folder of the same files. Each note,
// notebook, tag and file is a text named by its ID, with what is said of it at its end.
import { cleanPath, MAX_ENTRIES, type SourceFile } from './archive';
import { ImportError, type Pace } from './common';
import { timeOf } from './details';
import { addressOf, Folder, type Known, type Source } from './folder';

const text = new TextDecoder();

/** The files in a tar. */
export function openTar(bytes: Uint8Array): SourceFile[] {
	const out: SourceFile[] = [];
	const field = (at: number, from: number, length: number) =>
		text.decode(bytes.subarray(at + from, at + from + length)).replace(/\0.*$/s, '');
	let long = '';
	for (let at = 0; at + 512 <= bytes.length && bytes[at];) {
		const size = parseInt(field(at, 124, 12).trim() || '0', 8);
		const from = at + 512;
		if (!(size >= 0) || from + size > bytes.length)
			throw new ImportError('That file is damaged, or not all there.');
		const kind = field(at, 156, 1);
		const data = bytes.subarray(from, from + size);
		const prefix = field(at, 257, 5) === 'ustar' ? field(at, 345, 155) : '';
		const name = long || (prefix ? `${prefix}/` : '') + field(at, 0, 100);
		long = '';
		if (kind === 'L') long = text.decode(data).replace(/\0.*$/s, '');
		else if (kind === 'x') long = /\d+ path=([^\n]*)\n/.exec(text.decode(data))?.[1] ?? '';
		else if (kind === '' || kind === '0') {
			const path = cleanPath(name);
			if (path === null)
				throw new ImportError('That file has paths that lead outside it, so it was not opened.');
			out.push({ path, size, read: async () => data });
		}
		at = from + Math.ceil(size / 512) * 512;
		if (out.length > MAX_ENTRIES)
			throw new ImportError('That file holds more files than an import takes.');
	}
	return out;
}

interface Item {
	title: string;
	body: string;
	is: Map<string, string>;
}

function itemIn(source: string): Item | null {
	const lines = source.replace(/\r\n/g, '\n').trimEnd().split('\n');
	const is = new Map<string, string>();
	let i = lines.length - 1;
	for (; i >= 0 && lines[i].trim(); i--) {
		const m = /^([a-z_]+):(?: (.*))?$/.exec(lines[i]);
		if (!m) return null;
		is.set(m[1], m[2] ?? '');
	}
	if (!is.has('type_')) return null;
	const rest = lines.slice(0, Math.max(0, i));
	return { title: rest[0]?.trim() ?? '', body: rest.slice(2).join('\n'), is };
}

export const isJoplin = (files: SourceFile[]) => {
	const texts = files.filter((f) => /\.md$/i.test(f.path));
	return texts.length > 0 && texts.every((f) => /(?:^|\/)[0-9a-f]{32}\.md$/.test(f.path));
};

export async function readJoplin(files: SourceFile[], name: string, pace: Pace): Promise<Source> {
	const out = new Folder();
	const items = new Map<string, Item>();
	const resources = new Map<string, SourceFile>();
	for (const [i, f] of files.entries()) {
		await pace.step((0.6 * i) / files.length);
		const id = /([0-9a-f]{32})(?:\.[\w.]+)?$/.exec(f.path)?.[1];
		if (!id) continue;
		if (/(?:^|\/)resources\//.test(f.path)) resources.set(id, f);
		else if (/\.md$/.test(f.path)) {
			const item = itemIn(text.decode(await f.read(30 << 20)));
			if (item) items.set(id, item);
		}
	}
	const of = (type: string) => [...items].filter(([, x]) => x.is.get('type_') === type);
	const get = (x: Item, key: string) => x.is.get(key) ?? '';
	const gone = (x: Item) => !/^0?$/.test(get(x, 'deleted_time'));

	/** Where notes go that are in no notebook. */
	let loose = '';
	const dirs = new Map<string, string>();
	const dirOf = (id: string, deep = 0): string => {
		const had = dirs.get(id);
		if (had !== undefined) return had;
		const x = items.get(id);
		if (!x || get(x, 'type_') !== '2' || deep > 50) return (loose ||= out.free('', 'Notes', ''));
		dirs.set(id, '');
		const parent = get(x, 'parent_id');
		const dir = out.free(parent ? dirOf(parent, deep + 1) : '', x.title, '');
		dirs.set(id, dir);
		return dir;
	};
	const tags = new Map<string, string[]>();
	for (const [, x] of of('6')) {
		const tag = items.get(get(x, 'tag_id'))?.title;
		const note = get(x, 'note_id');
		if (tag) tags.set(note, [...(tags.get(note) ?? []), tag]);
	}
	const notes = of('1').filter(([, x]) => {
		if (gone(x)) out.notices.add('left-out', '', 'Notes in Joplin’s trash were left out.');
		else if (get(x, 'encryption_applied') === '1')
			out.notices.add(
				'left-out',
				'',
				'Encrypted notes can’t be read. Turn encryption off in Joplin and export again.'
			);
		else return true;
		return false;
	});
	const paths = new Map<string, string>();
	for (const [id, x] of notes) {
		const parent = get(x, 'parent_id');
		const dir = items.has(parent) ? dirOf(parent) : (loose ||= out.free('', 'Notes', ''));
		paths.set(id, out.free(dir, x.title, get(x, 'markup_language') === '2' ? '.html' : '.md'));
	}
	const files_ = new Map<string, string>();
	for (const [id, x] of of('4')) {
		const file = resources.get(id);
		if (!file) continue;
		const ending = get(x, 'file_extension') || /\.(\w+)$/.exec(file.path)?.[1] || 'bin';
		const said = (x.title || get(x, 'filename') || 'file').replace(/\.\w{1,8}$/, '');
		const at = out.free('Files', said, `.${ending.replace(/\W/g, '')}`);
		files_.set(id, out.add(at, file.read, file.size));
	}
	for (const [id, x] of notes) {
		const path = paths.get(id)!;
		const body = x.body.replace(/(?<![\w/]):\/([0-9a-f]{32})/g, (all, to: string) => {
			const at = paths.get(to) ?? files_.get(to);
			if (!at)
				out.notices.add('missing', x.title, 'A file or note it links to was not in the export.');
			return at ? addressOf(at) : all;
		});
		const about: Known = {
			title: x.title,
			tags: tags.get(id),
			made: timeOf(get(x, 'user_created_time') || get(x, 'created_time')),
			changed: timeOf(get(x, 'user_updated_time') || get(x, 'updated_time'))
		};
		const isTodo = get(x, 'is_todo') === '1';
		const isDone = isTodo && !/^0?$/.test(get(x, 'todo_completed'));
		const box = isTodo ? `- [${isDone ? 'x' : ' '}] ${x.title}\n\n` : '';
		out.add(path, box + body);
		out.about.set(path, about);
	}
	if (!notes.length) throw new ImportError('There are no notes in that export.');
	return {
		name,
		files: out.files,
		about: out.about,
		places: true,
		named: true,
		notices: out.notices
	};
}
