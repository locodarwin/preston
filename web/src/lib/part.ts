// Parts of the app that load when they are needed. With a service worker they come from this
// device; without one (plain HTTP), or before it has them, they need the server. This is the
// one place that says when one can't be had. A part asked for again is tried again.
import { getAbortSignal, onDestroy } from 'svelte';
import { toasts } from './toasts.svelte';

export const NEEDS_CONNECTION = 'This needs a connection.';

/** Whether an error is of a part of the app, or its styles, that did not load. Each browser has its words for it. */
export const isPartError = (err: unknown): boolean =>
	err instanceof Error &&
	/dynamically imported module|importing a module script failed|unable to preload css/i.test(
		err.message
	);

/** Whether the server has a new build, and with it none of this one's parts. The app says how it asks. */
let isNewBuild: () => Promise<boolean> = async () => false;
/** What says so to the person. */
let offerBuild = () => {};

let told: number | undefined;
/** Says that a part did not load, once at a time, or that there is a new build. */
export async function sayPart() {
	if (await isNewBuild().catch(() => false)) return offerBuild();
	if (toasts.items.some((t) => t.id === told)) return;
	told = toasts.show(NEEDS_CONNECTION);
}

/** Stylesheets that did not load. The browser, and the bundler's loader, would not ask for them again. */
const unstyled = new Set<string>();
/** Those of them that nothing on the page wants now. The next part that is loaded may. */
const letGo = new Set<string>();
let styling: Promise<unknown> | undefined;
/** Links that ask for one again. Whoever asked hears how it went, and may have let go since. */
const again = new WeakSet<Element>();

/** Loads the styles that did not load with their part. Fails if they still don't. */
async function styles(): Promise<void> {
	const one = (href: string) =>
		new Promise<void>((done, fail) => {
			const link = document.createElement('link');
			link.rel = 'stylesheet';
			link.crossOrigin = '';
			link.href = href;
			again.add(link);
			link.onload = () => {
				unstyled.delete(href);
				done();
			};
			link.onerror = () => fail(new Error(`Unable to preload CSS for ${href}`));
			document.head.append(link);
		});
	while (unstyled.size)
		await (styling ??= Promise.all([...unstyled].map(one)).finally(() => (styling = undefined)));
}

/** How long a stylesheet may take before what needs it is shown without. */
const STYLED_BY = 3000;
/**
 * Has the page go on without the stylesheets that are not here soon. The bundler's loader waits
 * for them before it gives a module that may well be here, and a connection that has gone
 * without a word can leave it waiting for minutes. Returns what calls it off.
 */
export function hurryStyles(then = () => {}): () => void {
	const timer = setTimeout(() => {
		for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'))
			if (!link.sheet) link.dispatchEvent(new Event('error'));
		then();
	}, STYLED_BY);
	return () => clearTimeout(timer);
}

const never = <T>() => new Promise<T>(() => {});

/** Says when what asks for a part is gone: the block or effect this is called in, or the component being made. */
export function asker(): AbortSignal | undefined {
	try {
		return getAbortSignal();
	} catch {
		// in none
	}
	try {
		const gone = new AbortController();
		onDestroy(() => gone.abort());
		return gone.signal;
	} catch {
		return undefined;
	}
}

/** Loads a part and tries for its styles, once: what someone wrote never waits for how it looks. */
export async function shown<T>(load: () => Promise<T>, gone = asker()): Promise<T> {
	loading++;
	for (const href of letGo) unstyled.add(href);
	letGo.clear();
	let callOff = () => {};
	const late = new Promise<void>((ok) => (callOff = hurryStyles(ok)));
	try {
		const made = await load();
		await Promise.race([styles().catch(() => restyle(gone)), late]);
		return made;
	} finally {
		loading--;
		callOff();
	}
}

const AGAIN = 1000;
const LONGEST = 15_000;
/**
 * Tries until it is there: soon, then ever later. Not once the server has a new build, nor
 * once what asked is gone.
 */
export async function insist<T>(
	load: () => Promise<T>,
	failed: () => void = () => {},
	gone = asker()
): Promise<T> {
	for (let wait = AGAIN; ; wait = Math.min(LONGEST, wait * 2)) {
		try {
			return await load();
		} catch (err) {
			if (!isPartError(err)) throw err;
			if (gone?.aborted) return never();
			// A server with a new build has it no more, however often it is asked.
			if (await isNewBuild().catch(() => false)) {
				offerBuild();
				return never();
			}
			failed();
		}
		await new Promise((ok) => setTimeout(ok, wait));
		if (gone?.aborted) return never();
	}
}

/** How many parts are on their way: they see to their styles themselves (shown). */
let loading = 0;
/** What wants the styles that are missing: until it is gone, or, for a page, signed out. */
const wanting = new Set<AbortSignal | undefined>();
let restyling: AbortController | undefined;
/** Asks for the styles that are missing until they are there, or nothing wants them any more. */
function restyle(gone?: AbortSignal) {
	if (gone?.aborted) return;
	if (gone && !wanting.has(gone))
		gone.addEventListener('abort', () => {
			wanting.delete(gone);
			if (!wanting.size) letGoOfStyles();
		});
	wanting.add(gone);
	if (restyling) return;
	const mine = (restyling = new AbortController());
	void insist(styles, undefined, mine.signal).then(() => {
		if (restyling === mine) letGoOfStyles();
	});
}
/** Signed out: what the app's pages still wait for is not asked for any more. */
export function letGoOfStyles() {
	restyling?.abort();
	restyling = undefined;
	wanting.clear();
	for (const href of unstyled) letGo.add(href);
	unstyled.clear();
}

/**
 * Loads a part for the page to show. If it can't, the person is told, and `undo` puts back
 * what asked for it (closes the dialog that never opened), so that pressing again asks again.
 * Without `undo` it is part of what is on the page, and comes once it can. One whose styles
 * can't be had is shown without them, and they come when they can.
 */
export async function part<T>(load: () => Promise<T>, undo?: () => void): Promise<T> {
	if (!undo) {
		let isSaid = false;
		const gone = asker();
		return insist(
			() => shown(load, gone),
			() => {
				if (!isSaid) void sayPart();
				isSaid = true;
			},
			gone
		);
	}
	try {
		return await shown(load);
	} catch (err) {
		if (!isPartError(err)) throw err;
		void sayPart();
		undo();
		return never();
	}
}

/**
 * Looks after every part there is: one that nobody caught the error of is told of here, and
 * styles that did not load are asked for until they do. Returns what stops it.
 */
export function watchParts(hasNew: () => Promise<boolean>, offer: () => void): () => void {
	[isNewBuild, offerBuild] = [hasNew, offer];
	const rejected = (e: PromiseRejectionEvent) => {
		if (!isPartError(e.reason)) return;
		e.preventDefault();
		void sayPart();
	};
	const failed = (e: Event) => {
		const link = e.target;
		if (!(link instanceof HTMLLinkElement) || link.rel !== 'stylesheet') return;
		link.remove();
		if (again.has(link)) return;
		unstyled.add(link.href);
		if (!loading) restyle();
	};
	// The loader's own word for it, before it gives up: let it go on, to the module.
	const preload = (e: Event) => {
		if (/unable to preload css/i.test(String((e as Event & { payload?: Error }).payload)))
			e.preventDefault();
	};
	window.addEventListener('vite:preloadError', preload);
	window.addEventListener('unhandledrejection', rejected);
	document.addEventListener('error', failed, { capture: true });
	return () => {
		window.removeEventListener('vite:preloadError', preload);
		window.removeEventListener('unhandledrejection', rejected);
		document.removeEventListener('error', failed, { capture: true });
	};
}
