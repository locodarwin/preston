import { updated } from '$app/state';

/**
 * Loads the part of a page just gone to: the editor, a tab's pages. Where the
 * server has a new build since this app was opened, that part of the old one is
 * gone, and the page starts again at its address, in the new build, as going to
 * another page does. What was typed is saved as the page goes. `leaving` notes
 * what the address does not say, for the page to go on with.
 */
export async function pagePart<T>(load: () => Promise<T>, leaving?: () => void): Promise<T> {
	try {
		return await load();
	} catch (err) {
		if (!(await updated.check().catch(() => false))) throw err;
		leaving?.();
		location.reload();
		return new Promise<never>(() => {});
	}
}
