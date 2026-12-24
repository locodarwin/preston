// The desktop app's few features, for the pages it shows.
// In a browser none of this exists and every call does nothing. The app allows
// these named commands to Preston's own server and to nothing else.

interface Internals {
	invoke(
		command: string,
		args?: Record<string, unknown>,
		options?: { headers: Record<string, string> }
	): Promise<unknown>;
	metadata?: { currentWindow?: { label?: string } };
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

/** The app's own settings on this computer (desktop/src-tauri/src/quick.rs). */
export interface AppSettings {
	/** The keys that open a quick note from any program, as a binding, or none. */
	keys: string;
	/** Why they don't work, if they don't. */
	problem: string | null;
	/** Whether the system lets a program take keys. */
	takes_keys: boolean;
	/** What opens a quick note, for a shortcut set in the system's own settings. */
	command: string;
	/** Whether closing the window leaves Preston running, with an icon in the tray. */
	keep_running: boolean;
}

/** The app's settings; null in a browser, or in an app older than these. */
export async function appSettings(): Promise<AppSettings | null> {
	return ((await call('desktop_settings').catch(() => null)) as AppSettings | null) ?? null;
}

/** Changes the keys for a quick note from any program. Fails with why they can't be had. */
export const setQuickKeys = (keys: string) => call('desktop_set_quick_keys', { keys });

export const setKeepRunning = (on: boolean) => call('desktop_set_keep_running', { on });

/** A readable copy of this place's notes on this computer (desktop/src-tauri/src/folder_copy.rs). */
export interface NotesCopy {
	on: boolean;
	/** The folder it is in, or would be. */
	folder: string;
	running: boolean;
	/** When it was last brought up to date, in seconds since 1970. */
	at: number | null;
	problem: string | null;
}

/** How that copy goes, once it is turned on or off, made now, or shown. Fails with why not. */
export const notesCopy = (what?: 'on' | 'off' | 'now' | 'show') =>
	call('desktop_copy', { what: what ?? null }) as Promise<NotesCopy>;

/** Whether this window is the app's for one note (desktop/src-tauri/src/note_windows.rs). */
export const isNoteWindow = () =>
	!!internals()?.metadata?.currentWindow?.label?.startsWith('note-');

/** Opens a note in a window of its own, in the app. Fails with why it can't. */
export const openNoteWindow = (id: string) => call('desktop_open_note', { id });

/**
 * Keeps this note's window on top of others, or no longer, and says whether it is; without
 * `on` it only says. Fails with why it can't.
 */
export const stayOnTop = async (on?: boolean) =>
	(await call('desktop_on_top', { on: on ?? null })) === true;

const QUICK = 'preston-quick-note';
const CLOSED = 'preston-window-closed';

/**
 * Opens a quick note whenever the app is asked for one, now if it was before this page had
 * loaded, and closes it as the window closes while Preston keeps running. Undone by the
 * function it returns.
 */
export function followQuickNote(open: () => void, close: () => void): () => void {
	if (!isDesktop()) return () => {};
	const look = () =>
		void call('desktop_take_quick').then(
			(asked) => asked === true && open(),
			() => {} // An app older than this.
		);
	look();
	window.addEventListener(QUICK, look);
	window.addEventListener(CLOSED, close);
	return () => {
		window.removeEventListener(QUICK, look);
		window.removeEventListener(CLOSED, close);
	};
}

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
