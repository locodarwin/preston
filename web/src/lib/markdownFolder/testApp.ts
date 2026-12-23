// Stands in for the desktop app's Markdown folder in the specs: the same
// answers as desktop/src-tauri/src/folder.rs, with the files in memory. The
// app's own rules (links, limits, what is not its own) are tested there.
import type { FolderFile, FolderListed, FolderOutcome, FolderPut } from '../desktop';

interface Request {
	name: string;
	put: FolderPut[];
	gone: string[][];
	current?: boolean;
	epoch?: string;
}
interface Project {
	on: boolean | null;
	deleted: boolean;
	name: string;
	list: Map<string, FolderFile & { content: string; epoch?: string }>;
	files: Map<string, string>;
}

/** What proves that a page is the one on show, as in desktop/src-tauri/src/main.rs. */
export const TEST_KEY = 'a-key';

export class TestApp {
	projects = new Map<string, Project>();
	allowed: boolean | null = true;
	/** What the person says when the app asks. */
	answer = true;
	asked = 0;
	local = true;
	reachable = true;
	/** An app from before there was a Markdown folder. */
	old = false;
	stop: FolderOutcome['stopped'] = null;
	/** Every command a page sent, by name. */
	calls: string[] = [];
	/** Every write, in order. */
	log: { project: string; request: Request }[] = [];
	/** The app's list of a project can't be read. */
	unread = false;
	/** The files it refuses. */
	refuse: (put: FolderPut) => boolean = () => false;

	of(id: string): Project {
		let p = this.projects.get(id);
		if (!p) {
			p = { on: null, deleted: false, name: '', list: new Map(), files: new Map() };
			this.projects.set(id, p);
		}
		return p;
	}
	list(id: string): FolderListed {
		const p = this.of(id);
		const whole = [...p.list].filter(([path, f]) => p.files.get(path) === f.content);
		return {
			on: this.unread ? false : p.on,
			stopped: this.unread ? 'unread' : null,
			allowed: this.local ? true : this.allowed,
			local: this.local,
			deleted: p.deleted,
			reachable: this.reachable,
			path: `/home/wren/Documents/Preston/${p.name}`,
			files: Object.fromEntries(
				whole.map(([path, { id, at, note, uses }]) => [path, { id, at, note, uses }])
			)
		};
	}
	set(id: string, on: boolean): FolderListed {
		if (on && !this.local && this.allowed === null) {
			this.asked++;
			this.allowed = this.answer;
		}
		const p = this.of(id);
		if (!on || this.local || this.allowed) {
			if (on && p.deleted) {
				this.projects.delete(id);
				this.of(id).on = true;
			} else p.on = on;
		}
		return this.list(id);
	}
	write(id: string, request: Request): FolderOutcome {
		const out: FolderOutcome = { stopped: null, written: [], newer: [], kept: [], failed: [] };
		const p = this.of(id);
		if (!p.on) return { ...out, stopped: 'off' };
		if (this.stop) return { ...out, stopped: this.stop };
		if (p.list.size && !p.files.size) {
			p.deleted = true;
			return { ...out, stopped: 'deleted' };
		}
		out.refused = request.put
			.filter(this.refuse)
			.map((f) => ({ path: f.path.join('/'), why: 'that name can’t be used.' }));
		this.log.push({ project: id, request });
		p.name = request.name;
		const isPast = (had: { epoch?: string }) =>
			!!had.epoch && !!request.epoch && had.epoch !== request.epoch;
		const gone = request.gone.map((names) => names.join('/'));
		const put = request.put.filter((f) => !this.refuse(f));
		const aside = (path: string, why: string) => {
			const to = path.replace(/\.(\w+)$/, ` (${why}, 2026-12-22).$1`);
			p.files.set(to, p.files.get(path)!);
			out.kept.push(to.split('/').at(-1)!);
		};
		for (const { path: names, id: of = '', at = 0, note = '', uses = [], ...f } of put) {
			const path = names.join('/');
			const content = f.text ?? f.picture!;
			const there = p.files.get(path);
			const had = p.list.get(path);
			if (there !== undefined && there !== content) {
				if (there !== had?.content) aside(path, 'changed outside Preston');
				// The rule of a server that was put back: worth_keeping in folder.rs.
				else if (isPast(had) || (had.id === of ? had.at > at : !gone.includes(path))) {
					aside(path, had.at > at ? 'newer copy' : 'earlier copy');
					for (const u of had.uses ?? []) p.list.delete(u);
				}
			}
			p.files.set(path, content);
			p.list.set(path, { id: of, at, note, uses, content, epoch: request.epoch });
			out.written.push(path);
		}
		const putting = new Set(put.map((f) => f.path.join('/')));
		for (const path of gone) {
			if (putting.has(path)) continue;
			const had = p.list.get(path);
			if (had?.id && isPast(had)) aside(path, 'earlier copy');
			if (p.files.get(path) === had?.content) p.files.delete(path);
			p.list.delete(path);
		}
		return out;
	}
	/** What a page finds in the app's window. */
	internals = {
		invoke: async (
			command: string,
			args: Record<string, unknown> = {},
			options?: { headers: Record<string, string> }
		): Promise<unknown> => {
			this.calls.push(command);
			// As Tauri says it, in a build of a release.
			if (this.old) return Promise.reject(`Command ${command} not allowed by ACL`);
			if (command === 'desktop_page_key') {
				// In the page itself; the browser tests, which run this elsewhere, do it there.
				if (typeof window !== 'undefined')
					Object.assign(window, { __PRESTON_PAGE_KEY__: TEST_KEY });
				return null;
			}
			if (options?.headers['Preston-Page-Key'] !== TEST_KEY)
				return Promise.reject("That's only for the place on show.");
			const id = args.project as string;
			// As they cross to the app, so that nothing is shared with it.
			const copied = structuredClone(args);
			if (command === 'desktop_folder_list') return this.list(id);
			if (command === 'desktop_folder_set') return this.set(id, args.on as boolean);
			if (command === 'desktop_folder_write') return this.write(id, copied.request as Request);
			if (command === 'desktop_folder_show') return null;
			throw new Error(`There is no ${command}.`);
		}
	};
}
