// Keeps the notebook theme in use in step with the notebook that offers
// it (notebookThemes.svelte.ts), and works out the theme notice: the
// notebook's suggestion, or that the theme in use is no longer offered.
// The app layout runs both, and has the engine already; the sign-in page
// never loads this.
import { preferences } from '../preferences.svelte';
import { session } from '../session.svelte';
import { engine } from '../sync/engine.svelte';
import type { NotebookTheme } from '../sync/entities';
import { themes } from './themes.svelte';
import { suggestion, notebookDoc, notebookThemes, type Kept } from './notebookThemes.svelte';

/**
 * Follows the theme in use, in an effect: when a notebook offers it,
 * keeps that notebook's copy, so an admin's update shows on the next
 * sync; when the notebook no longer does, marks it gone. A theme of the
 * person's own, or a built-in, lets go of any kept.
 */
export function followNotebookTheme() {
	const id = preferences.current.customTheme;
	const user = session.user?.id ?? null;
	const kept = notebookThemes.kept;
	if (!id || !user || themes.get(id)) {
		notebookThemes.forget();
		return;
	}
	if (kept && kept.doc.id !== id) notebookThemes.forget();
	// The notebook kept with it first; on a device that never kept it,
	// whichever of the person's notebooks offers it.
	const list = session.notebooks;
	const first = list.find((w) => w.id === kept?.ws);
	for (const w of first ? [first, ...list.filter((x) => x !== first)] : list) {
		const t = engine.replica(w.id)?.notebookTheme(id);
		const doc = t && notebookDoc(t);
		if (doc) {
			notebookThemes.keep(w.id, w.name, doc, user);
			return;
		}
	}
	if (!kept || kept.doc.id !== id || !list.length) return;
	// Left the notebook, or it was unpublished there (or never came: a
	// copy from the server that lacks it).
	if (!first || engine.hasCopy(kept.ws)) notebookThemes.lose();
}

/** Whether a theme is one a notebook offers, which is no one's own to fetch. */
export function isNotebookTheme(id: string | null | undefined): boolean {
	if (!id) return false;
	return (
		!!notebookThemes.get(id) ||
		session.notebooks.some((w) => engine.replica(w.id)?.notebookTheme(id))
	);
}

/** Tells the picker what the notebook in view offers, in an effect. */
export function followOffered() {
	const w = session.notebook;
	const list = w && !w.isPersonal ? (engine.replica(w.id)?.notebookThemes() ?? []) : [];
	notebookThemes.offer(w && list.length ? { ws: w.id, wsName: w.name, list } : null);
}

export type ThemeNotice =
	| { kind: 'gone'; kept: Kept }
	| { kind: 'suggest'; ws: string; wsName: string; theme: NotebookTheme };

/**
 * What the theme notice says, if anything: the theme in use is gone, or
 * the notebook in view suggests one this person has not answered and is
 * not using.
 */
export function themeNotice(): ThemeNotice | null {
	const id = preferences.current.customTheme;
	const kept = notebookThemes.kept;
	if (kept?.gone && kept.doc.id === id) return { kind: 'gone', kept };
	const w = session.notebook;
	if (!w || w.isPersonal) return null;
	const t = suggestion(engine.replica(w.id)?.notebookThemes() ?? []);
	if (!t || t.id === id || preferences.current.themeAnswers.includes(t.id)) return null;
	return { kind: 'suggest', ws: w.id, wsName: w.name, theme: t };
}
