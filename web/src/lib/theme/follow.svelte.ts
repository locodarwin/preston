// Keeps the library theme in use in step with the library that offers
// it (libraryThemes.svelte.ts), and works out the theme notice: the
// library's suggestion, or that the theme in use is no longer offered.
// The app layout runs both, and has the engine already; the sign-in page
// never loads this.
import { preferences } from '../preferences.svelte';
import { session } from '../session.svelte';
import { engine } from '../sync/engine.svelte';
import type { LibraryTheme } from '../sync/entities';
import { themes } from './themes.svelte';
import { suggestion, libraryDoc, libraryThemes, type Kept } from './libraryThemes.svelte';

/**
 * Follows the theme in use, in an effect: when a library offers it,
 * keeps that library's copy, so an admin's update shows on the next
 * sync; when the library no longer does, marks it gone. A theme of the
 * person's own, or a built-in, lets go of any kept.
 */
export function followLibraryTheme() {
	const id = preferences.current.customTheme;
	const user = session.user?.id ?? null;
	const kept = libraryThemes.kept;
	if (!id || !user || themes.get(id)) {
		libraryThemes.forget();
		return;
	}
	if (kept && kept.doc.id !== id) libraryThemes.forget();
	// The library kept with it first; on a device that never kept it,
	// whichever of the person's libraries offers it.
	const list = session.libraries;
	const first = list.find((w) => w.id === kept?.ws);
	for (const w of first ? [first, ...list.filter((x) => x !== first)] : list) {
		const t = engine.replica(w.id)?.libraryTheme(id);
		const doc = t && libraryDoc(t);
		if (doc) {
			libraryThemes.keep(w.id, w.name, doc, user);
			return;
		}
	}
	if (!kept || kept.doc.id !== id || !list.length) return;
	// Left the library, or it was unpublished there (or never came: a
	// copy from the server that lacks it).
	if (!first || engine.hasCopy(kept.ws)) libraryThemes.lose();
}

/** Whether a theme is one a library offers, which is no one's own to fetch. */
export function isLibraryTheme(id: string | null | undefined): boolean {
	if (!id) return false;
	return (
		!!libraryThemes.get(id) || session.libraries.some((w) => engine.replica(w.id)?.libraryTheme(id))
	);
}

/** Tells the picker what the library in view offers, in an effect. */
export function followOffered() {
	const w = session.library;
	const list = w && !w.isPersonal ? (engine.replica(w.id)?.libraryThemes() ?? []) : [];
	libraryThemes.offer(w && list.length ? { ws: w.id, wsName: w.name, list } : null);
}

export type ThemeNotice =
	| { kind: 'gone'; kept: Kept }
	| { kind: 'suggest'; ws: string; wsName: string; theme: LibraryTheme };

/**
 * What the theme notice says, if anything: the theme in use is gone, or
 * the library in view suggests one this person has not answered and is
 * not using.
 */
export function themeNotice(): ThemeNotice | null {
	const id = preferences.current.customTheme;
	const kept = libraryThemes.kept;
	if (kept?.gone && kept.doc.id === id) return { kind: 'gone', kept };
	const w = session.library;
	if (!w || w.isPersonal) return null;
	const t = suggestion(engine.replica(w.id)?.libraryThemes() ?? []);
	if (!t || t.id === id || preferences.current.themeAnswers.includes(t.id)) return null;
	return { kind: 'suggest', ws: w.id, wsName: w.name, theme: t };
}
