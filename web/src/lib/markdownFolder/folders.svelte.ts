// Keeps the Markdown folder of each project that has one up to date while the
// desktop app is open (docs/markdown-folder.md): a few seconds after the
// typing stops, and at least every half minute during it. One project at a
// time. Nothing here runs in a browser.
import { SvelteMap } from 'svelte/reactivity';
import { isDesktop, listFolder, setFolder, showFolder, type FolderStop } from '../desktop';
import { onSignOut } from '../forgetting';
import { engine } from '../sync/engine.svelte';
import type { Project } from '../sync/entities';
import type { Replica } from '../sync/replica.svelte';
import { toasts } from '../toasts.svelte';
import { folderApp, forgetMade, isMadeHere } from './made.svelte';
import { projectMark } from './plan';
import { writeProject } from './writeFolder';

export const TIMES = {
	/** How often changes are looked for. */
	look: 2000,
	/** How long after the last change it is written, and the longest it waits. */
	settle: 3000,
	longest: 30_000,
	/** When what could not be written is tried again. */
	again: 60_000,
	/** How long another computer's later files are left for this one to catch up. */
	behind: 600_000
};

export interface FolderState {
	on: boolean;
	allowed: boolean | null;
	local: boolean;
	path: string;
	/** Why nothing is written now, or null. */
	stopped: FolderStop | null;
	/** Files that are not written, by the names they would have; `why` when they never will be. */
	left: { path: string; why?: string }[];
	/** Whether another computer's later files are there. */
	newer: boolean;
	/** When it was last brought up to date. */
	written: number | null;
}

interface Watched {
	/** What the project was like when it was last written, and when last looked at. */
	written: string;
	seen: string;
	/** When it began to differ, and when it last changed. */
	since: number;
	changed: number;
	/** When to try again though nothing changed. */
	retry: number;
	/** How often in a row something was not written. */
	failures: number;
	/** Since when another computer's later files are there. */
	newer: number;
}

/** What there is of each project's folder on this computer, by project ID. */
export const folders = new SvelteMap<string, FolderState>();
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- plain: nothing draws from it
const watched = new Map<string, Watched>();
/** Reasons already said, so that each is said once while the app is open. */
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- plain: nothing draws from it
const said = new Set<string>();
/** When to look again at a project that something went wrong with. */
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- plain: nothing draws from it
const troubled = new Map<string, number>();
let run = 0;
let job: AbortController | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

const fresh = (): Watched => ({
	written: '',
	seen: '',
	since: 0,
	changed: 0,
	retry: 0,
	failures: 0,
	newer: 0
});

/** Asks the app how a project's folder is, and turns it on where that is the rule. */
export async function lookAt(projectId: string): Promise<FolderState> {
	let listed = await listFolder(projectId);
	// On for places on this computer and for projects made here; any other is
	// somebody's to turn on, so that no shared book is copied here unasked.
	const made = isMadeHere(projectId);
	if (listed.on === null && listed.allowed !== false && (made || (listed.local && listed.allowed)))
		listed = await setFolder(projectId, true);
	// Only now, so that it is still one made here if that failed or the page went away.
	if (made && !listed.stopped) forgetMade(projectId);
	return keep(projectId, listed);
}

type Listed = Awaited<ReturnType<typeof listFolder>>;
function keep(projectId: string, listed: Listed, stopped: FolderStop | null = null): FolderState {
	const state: FolderState = {
		on: listed.on === true,
		allowed: listed.allowed,
		local: listed.local,
		path: listed.path,
		stopped: listed.deleted
			? 'deleted'
			: (listed.stopped ?? (listed.reachable ? stopped : 'unreachable')),
		left: folders.get(projectId)?.left ?? [],
		newer: folders.get(projectId)?.newer ?? false,
		written: folders.get(projectId)?.written ?? null
	};
	if (Object.keys(listed.files).length) folderApp.hasFiles = true;
	folders.set(projectId, state);
	return state;
}

/** Turns a project's folder on or off; on again also makes one that was deleted. */
export async function turnFolder(projectId: string, on: boolean): Promise<FolderState> {
	const state = keep(projectId, await setFolder(projectId, on));
	watched.set(projectId, fresh());
	for (const key of said) if (key.startsWith(projectId)) said.delete(key);
	return state;
}

const WHY = {
	unreachable: 'your Documents folder can’t be reached.',
	linked: 'Documents/Preston, or its folder there, is a link to another place.',
	unread: 'Preston can’t read its list of the files.',
	failed: 'nothing can be written there.'
};

function say(project: Project, stopped: FolderStop) {
	const key = `${project.id} ${stopped}`;
	if (said.has(key)) return;
	said.add(key);
	const of = `The Markdown folder of ${project.name}`;
	if (stopped === 'deleted')
		toasts.show(`${of} was deleted, so Preston no longer writes it.`, {
			action: { label: 'Write it again', run: () => void turnFolder(project.id, true) }
		});
	else if (stopped in WHY)
		toasts.show(`${of} is not up to date: ${WHY[stopped as keyof typeof WHY]}`, { tone: 'error' });
	else if (stopped === 'unsaved')
		toasts.show(
			`Preston can’t save its list of the files in the Markdown folder of ${project.name}. The files themselves are up to date.`,
			{ tone: 'error' }
		);
	else if (stopped === 'disk-full')
		toasts.show(`${of} is not up to date: this computer's disk is nearly full.`, { tone: 'error' });
	else if (stopped === 'too-much')
		toasts.show(`${of} is not up to date: it is too large.`, { tone: 'error' });
}

/** Says once that files are not written, and names the first. */
function sayLeft(project: Project, left: FolderState['left']) {
	const isNew = left.filter((l) => !said.has(`${project.id} ${l.path} ${l.why ?? ''}`));
	if (!isNew.length) return;
	for (const l of isNew) said.add(`${project.id} ${l.path} ${l.why ?? ''}`);
	toasts.show(`The Markdown folder of ${project.name} is not up to date. ${whatIsLeft(left)}`, {
		tone: 'error'
	});
}

/** What is not written in a project's folder, for the person. */
export function whatIsLeft(left: FolderState['left']): string {
	const [one] = left;
	if (!one) return '';
	const name = `“${one.path.split('/').at(-1)}”`;
	const more = left.length - 1;
	const names = more ? `${name} and ${more} other ${more === 1 ? 'file' : 'files'}` : name;
	// With several, the first one's reason would be said of all.
	if (left.every((l) => l.why))
		return more ? `${names} can’t be written.` : `${names} can’t be written: ${one.why}`;
	return `${names} could not be written. Preston will try again.`;
}

/** How the app names a file that Preston wrote, but not lately or not here: from a backup, say. */
const EARLIER = /\(earlier copy, [\d-]+(?: \d+)?\)\.\w+$/;
/** And one that is later than what the project has now, as after a server was put back. */
const LATER = /\(newer copy, [\d-]+(?: \d+)?\)\.\w+$/;

function sayKept(project: Project, kept: string[]) {
	const [one] = kept;
	const what = kept.every((k) => LATER.test(k))
		? kept.length === 1
			? `The Markdown folder of ${project.name} had a newer copy of a file than Preston has. It is kept as “${one}”.`
			: `The Markdown folder of ${project.name} had newer copies of ${kept.length} files than Preston has. They are kept beside the others.`
		: kept.every((k) => EARLIER.test(k))
			? kept.length === 1
				? `The Markdown folder of ${project.name} had an earlier copy of a file. It is kept as “${one}”.`
				: `The Markdown folder of ${project.name} had earlier copies of ${kept.length} files. They are kept beside the new ones.`
			: kept.length === 1
				? `A file of ${project.name} was changed outside Preston. Your version is kept as “${one}”.`
				: `Files of ${project.name} were changed outside Preston. Your ${kept.length} versions are kept beside the new files.`;
	toasts.show(what, {
		sticky: true,
		closable: true,
		action: { label: 'Show folder', run: () => void showFolder(project.id).catch(() => {}) }
	});
}

async function write(ws: string, replica: Replica, project: Project, mark: string) {
	const w = watched.get(project.id)!;
	const listed = await listFolder(project.id);
	let state = keep(project.id, listed);
	if (!state.on || state.stopped) {
		w.retry = Date.now() + TIMES.again;
		if (state.stopped === 'deleted') w.written = mark;
		else if (state.stopped) say(project, state.stopped);
		return;
	}
	// Another computer that is ahead of this one is waited for. Once this one has had all
	// there is for a while, what is later here is from before the server was put back.
	const isCurrent = !!w.newer && Date.now() - w.newer >= TIMES.behind && engine.state === 'synced';
	const result = await writeProject(ws, replica, project, listed, job?.signal, isCurrent);
	const { stopped } = result;
	const left = [...result.failed.map((path) => ({ path })), ...result.refused];
	state = { ...state, stopped, left, newer: result.newer };
	if (!stopped || stopped === 'unsaved') {
		w.written = mark;
		w.since = 0;
		if (!result.failed.length) state.written = Date.now();
	}
	w.newer = result.newer ? w.newer || Date.now() : 0;
	w.failures = result.failed.length || stopped ? w.failures + 1 : 0;
	w.retry = stopped || result.again || result.newer ? Date.now() + TIMES.again : 0;
	if (!state.path || state.stopped === 'deleted' || !state.written)
		state.path = (await listFolder(project.id)).path;
	folders.set(project.id, state);
	// A file that is open in a program for a moment is no news: only if it lasts.
	if (stopped && (stopped !== 'failed' || w.failures > 1)) say(project, stopped);
	if (stopped !== 'failed' && (result.refused.length || w.failures > 1)) sayLeft(project, left);
	if (result.kept.length) sayKept(project, result.kept);
}

/** Looks at every project once, and writes those whose time has come. */
export async function lookRound(now = () => Date.now()): Promise<void> {
	const mine = run;
	for (const [ws, replica] of [...engine.replicas]) {
		for (const project of replica.projects()) {
			if (mine !== run) return;
			if ((troubled.get(project.id) ?? 0) > now()) continue;
			try {
				await lookOnce(ws, replica, project, now);
				troubled.delete(project.id);
			} catch (err) {
				if (mine !== run || job?.signal.aborted) return;
				// It holds up no other project, and is tried again in a while.
				const isSecond = troubled.has(project.id);
				troubled.set(project.id, now() + TIMES.again);
				const state = folders.get(project.id);
				if (state?.on) {
					folders.set(project.id, { ...state, stopped: 'failed' });
					if (isSecond) say(project, 'failed');
				}
				console.warn('Preston: a Markdown folder was not written', project.id, err);
			}
		}
	}
}

async function lookOnce(ws: string, replica: Replica, project: Project, now: () => number) {
	let state = folders.get(project.id) ?? (await lookAt(project.id));
	if (state.stopped === 'unread' && !state.on) {
		// Whether it is on can't be told yet. It is asked again, not at every look.
		const w = watched.get(project.id);
		if (w && now() < w.retry) return;
		state = await lookAt(project.id);
		watched.set(project.id, { ...fresh(), retry: now() + TIMES.again });
		if (state.stopped === 'unread') say(project, 'unread');
	}
	if (!state.on || state.stopped === 'deleted' || state.stopped === 'not-allowed') return;
	let w = watched.get(project.id);
	// Not looked at since the app opened: it may have changed while it was closed.
	if (!w) watched.set(project.id, (w = fresh()));
	const mark = projectMark(replica, project.id);
	if (mark !== w.seen) {
		// The first look is no change of now.
		w.changed = w.seen ? now() : 0;
		w.since ||= w.changed;
		w.seen = mark;
	}
	const settled = now() - w.changed >= TIMES.settle || now() - w.since >= TIMES.longest;
	const due = mark !== w.written && settled && (!state.stopped || now() >= w.retry);
	if (due || (w.retry && now() >= w.retry)) await write(ws, replica, project, mark);
}

/** Whether the app turned a command down as one it doesn't have, or doesn't allow a page. */
const isUnknown = (err: unknown) =>
	/\bcommand\b.*\bnot (found|allowed)\b|\bnot allowed\b.*\bcommand\b/i.test(String(err));

/** Starts keeping the folders up to date, in the desktop app; the function it returns stops it. */
export function keepFolders(): () => void {
	if (!isDesktop()) return () => {};
	const mine = ++run;
	job = new AbortController();
	const next = async () => {
		try {
			if (!folderApp.known) {
				// Asked of no project: only whether the app knows the question.
				await listFolder('');
				if (mine !== run) return;
				folderApp.known = true;
			}
			await lookRound();
		} catch (err) {
			if (mine !== run || job?.signal.aborted) return;
			// An app older than this page has no such commands, and never will while it runs.
			if (!folderApp.known && isUnknown(err)) return;
			console.warn('Preston: the Markdown folder was not written', err);
		}
		if (mine === run) timer = setTimeout(next, TIMES.look);
	};
	void next();
	return stop;
}

function stop() {
	run++;
	job?.abort();
	clearTimeout(timer);
	folderApp.known = false;
	folderApp.hasFiles = false;
	folders.clear();
	watched.clear();
	said.clear();
	troubled.clear();
}
onSignOut(stop);
