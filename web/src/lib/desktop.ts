// The desktop app's few features, for the pages it shows.
// In a browser none of this exists and every call does nothing. The app allows
// these named commands to Preston's own server and to nothing else.

interface Internals {
	invoke(
		command: string,
		args?: Record<string, unknown>,
		options?: { headers: Record<string, string> }
	): Promise<unknown>;
}

const internals = (): Internals | undefined =>
	typeof window === 'undefined'
		? undefined
		: (window as unknown as { __TAURI_INTERNALS__?: Internals }).__TAURI_INTERNALS__;

/** Whether this page is showing in the desktop app. */
export const isDesktop = () => !!internals();

function call(command: string, args?: Record<string, unknown>): Promise<unknown> {
	const tauri = internals();
	return tauri ? tauri.invoke(command, args) : Promise.resolve(undefined);
}

/** What the app says to a page without the key of the page on show. */
const NOT_ON_SHOW = /for the place on show/;

/**
 * Asks the app for what it does only for the page on show. It proves that with a key,
 * which the app puts in the page itself: while the window goes from one server to
 * another, the first one's page still runs, and must not be taken for the second's. A
 * key is for one showing, so with an old one it is asked for again.
 */
async function ask(command: string, args: Record<string, unknown>): Promise<unknown> {
	const tauri = internals();
	if (!tauri) return undefined;
	const page = window as unknown as { __PRESTON_PAGE_KEY__?: string };
	for (let last = false; ; last = true) {
		if (!page.__PRESTON_PAGE_KEY__) await tauri.invoke('desktop_page_key');
		for (let i = 0; i < 100 && !page.__PRESTON_PAGE_KEY__; i++)
			await new Promise((r) => setTimeout(r, 20));
		const headers = { 'Preston-Page-Key': page.__PRESTON_PAGE_KEY__ ?? '' };
		try {
			return await tauri.invoke(command, args, { headers });
		} catch (err) {
			if (last || !NOT_ON_SHOW.test(String(err))) throw err;
			page.__PRESTON_PAGE_KEY__ = '';
		}
	}
}

/** The code and secret of a sign-in the app is finishing, if it is, for this server. */
export async function takeDesktopSignIn(): Promise<{ code: string; verifier: string } | null> {
	return (
		((await call('desktop_take_sign_in')) as { code: string; verifier: string } | null) ?? null
	);
}

/**
 * Whether the app sent its window to this page to clear what it keeps for this server,
 * and whether to ask about edits not sent yet first; null in a browser, or when it
 * didn't. The app answers only its own forget page for that server, once.
 */
export async function takeDesktopForget(): Promise<{ ask: boolean } | null> {
	return ((await call('desktop_take_forget')) as { ask: boolean } | null) ?? null;
}

/**
 * Tells the app how clearing went: "done", with whether the server ended the session,
 * or "canceled" to change nothing, or "failed".
 */
export function desktopForgot(outcome: 'done' | 'canceled' | 'failed', ended: boolean) {
	return call('desktop_forgot', { outcome, ended });
}

/** A file of the Markdown folder, as the app's list has it (docs/markdown-folder.md). */
export interface FolderFile {
	/** A section's ID, or nothing. */
	id: string;
	/** When the section was last changed, in milliseconds. */
	at: number;
	/** The page's notes: what the section was like, and the pictures it shows. */
	note: string;
	uses?: string[];
}
export interface FolderPut extends Partial<FolderFile> {
	path: string[];
	text?: string;
	/** A picture's bytes, as base64. */
	picture?: string;
}
export type FolderStop =
	| 'not-allowed'
	| 'off'
	| 'deleted'
	| 'unreachable'
	/** Documents/Preston or the project's folder is a link, which the app doesn't follow. */
	| 'linked'
	| 'disk-full'
	| 'too-much'
	/** The app's own list of the files can't be read, so that it is off for now. */
	| 'unread'
	/** The files are written, and the list could not be saved. */
	| 'unsaved'
	| 'failed';

/** What there is of a project in the Markdown folder on this computer. */
export interface FolderListed {
	/** Null when nobody has said whether it is on here. */
	on: boolean | null;
	/** Whether the person lets this server write here: null until the app has asked. */
	allowed: boolean | null;
	/** Whether this is a place on this computer. */
	local: boolean;
	deleted: boolean;
	reachable: boolean;
	/** Why the rest may not be so, when the app can't read its own list. */
	stopped?: FolderStop | null;
	path: string;
	/** The files that are as the app wrote them, by path. */
	files: Record<string, FolderFile>;
}
export interface FolderOutcome {
	stopped: FolderStop | null;
	written: string[];
	newer: string[];
	/** Files that were not the app's to replace, by the names they were kept under. */
	kept: string[];
	/** Those that could not be written now, and may be later. */
	failed: string[];
	/** Those that never will be as they are, and why. */
	refused?: { path: string; why: string }[];
}

export const listFolder = (project: string) =>
	ask('desktop_folder_list', { project }) as Promise<FolderListed>;

/** Turns a project's folder on or off. For a server's first one, the app asks the person. */
export const setFolder = (project: string, on: boolean) =>
	ask('desktop_folder_set', { project, on }) as Promise<FolderListed>;

export const writeFolder = (
	project: string,
	request: {
		name: string;
		put: FolderPut[];
		/** Files no longer wanted, some of which others may take the name of. */
		gone: string[][];
		/** This page has had all there is from its server for a while. */
		current?: boolean;
		/** Changes when the server is put back from a backup. */
		epoch?: string;
	}
) => ask('desktop_folder_write', { project, request }) as Promise<FolderOutcome>;

/** Shows a project's folder in the computer's file manager. */
export const showFolder = (project: string) => ask('desktop_folder_show', { project });

/** Goes where a link for a new tab leads, keeping the window on Preston for a stored file. */
const go = (href: string, name: string) =>
	void import('./storedFile').then((m) => m.follow(href, name));

/**
 * Opens a link in a new tab, or in the app as keepLinksInWindow does. `name` is
 * what a picture it leads to is called.
 */
export function openLink(href: string, name: string) {
	if (isDesktop()) go(href, name);
	else window.open(href, '_blank', 'noopener,noreferrer');
}

/**
 * Sends a link meant for a new tab through this window's own address: the app has one
 * window, and passes anything from elsewhere to the person's browser. Linux's webview
 * would do nothing with such a link. One of this Preston's stored files never takes the
 * window, since a picture or PDF would fill it with no way back to Preston: it shows over
 * the page as a picture, or else downloads. Undone by the function it returns.
 */
export function keepLinksInWindow(): () => void {
	if (!isDesktop()) return () => {};
	const click = (e: MouseEvent) => {
		const link = (e.target as Element | null)?.closest?.<HTMLAnchorElement>('a[target="_blank"]');
		if (!link || e.defaultPrevented || e.button !== 0) return;
		e.preventDefault();
		go(link.href, link.textContent?.trim() ?? '');
	};
	const open = window.open;
	window.open = (url?: string | URL) => {
		if (url) go(String(url), '');
		return null;
	};
	document.addEventListener('click', click);
	return () => {
		window.open = open;
		document.removeEventListener('click', click);
	};
}

/**
 * In the app, right-click opens Preston's own menus and nothing else: the webview's
 * (Back, Reload, Inspect) would act on the app itself. Text keeps it, for cut,
 * copy, paste and spelling: fields, the editor, and text selected under the
 * pointer. Preston's menus stop the event before it gets here. Undone by the
 * function it returns.
 */
export function onlyPrestonMenus(): () => void {
	if (!isDesktop()) return () => {};
	const contextmenu = (e: MouseEvent) => {
		if (!keepsBrowserMenu(e.target)) e.preventDefault();
	};
	document.addEventListener('contextmenu', contextmenu);
	return () => document.removeEventListener('contextmenu', contextmenu);
}

/** Whether a right-click here is on text, which keeps the browser's menu. */
export function keepsBrowserMenu(target: EventTarget | null): boolean {
	const el = target instanceof Element ? target : null;
	if (!el) return false;
	if (el.closest('input, textarea, [contenteditable="true"], [contenteditable=""]')) return true;
	const selection = document.getSelection();
	return !!selection && !selection.isCollapsed && selection.containsNode(el, true);
}
