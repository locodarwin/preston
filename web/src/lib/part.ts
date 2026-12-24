// Parts of the app that load when they are needed. With a service worker they come from this
// device; without one (plain HTTP), or before it has them, they need the server. This is the
// one place that says when one can't be had. A part asked for again is tried again.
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
let styling: Promise<unknown> | undefined;

/** Loads the styles that did not load with their part. Fails if they still don't. */
async function styles(): Promise<void> {
	const one = (href: string) =>
		new Promise<void>((done, fail) => {
			const link = document.createElement('link');
			link.rel = 'stylesheet';
			link.crossOrigin = '';
			link.href = href;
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

const AGAIN = 1000;
const LONGEST = 15_000;

/** Tries until it is there: soon, then ever later. Not once the server has a new build. */
export async function insist<T>(load: () => Promise<T>, failed: () => void = () => {}): Promise<T> {
	for (let wait = AGAIN; ; wait = Math.min(LONGEST, wait * 2)) {
		try {
			const made = await load();
			await styles();
			return made;
		} catch (err) {
			if (!isPartError(err)) throw err;
			// A server with a new build has it no more, however often it is asked.
			if (await isNewBuild().catch(() => false)) {
				offerBuild();
				return new Promise<never>(() => {});
			}
			failed();
		}
		await new Promise((ok) => setTimeout(ok, wait));
	}
}

/**
 * Loads a part for the page to show. If it can't, the person is told, and `undo` puts back
 * what asked for it (closes the dialog that never opened), so that pressing again asks again.
 * Without `undo` it is part of what is on the page, and comes once it can.
 */
export async function part<T>(load: () => Promise<T>, undo?: () => void): Promise<T> {
	if (!undo) {
		let isSaid = false;
		return insist(load, () => {
			if (!isSaid) void sayPart();
			isSaid = true;
		});
	}
	try {
		const made = await load();
		await styles();
		return made;
	} catch (err) {
		if (!isPartError(err)) throw err;
		void sayPart();
		undo();
		return new Promise<never>(() => {});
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
		if (unstyled.size) return void unstyled.add(link.href);
		unstyled.add(link.href);
		void insist(async () => {});
	};
	window.addEventListener('unhandledrejection', rejected);
	document.addEventListener('error', failed, { capture: true });
	return () => {
		window.removeEventListener('unhandledrejection', rejected);
		document.removeEventListener('error', failed, { capture: true });
	};
}
