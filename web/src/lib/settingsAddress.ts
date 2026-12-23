// The address of each notebook page in Settings, apart from the rail
// (settingsNav.ts), so links to them from anywhere in the app stay small.
import { resolve } from '$app/paths';

/** A notebook's pages in Settings, by the last part of their address. */
export type NotebookPage = 'general' | 'people' | 'themes';

/** The address of a notebook's page in Settings. */
export function notebookSettings(ws: string, p: NotebookPage): string {
	switch (p) {
		case 'general':
			return resolve('/(app)/settings/w/[ws]/general', { ws });
		case 'people':
			return resolve('/(app)/settings/w/[ws]/people', { ws });
		case 'themes':
			return resolve('/(app)/settings/w/[ws]/themes', { ws });
	}
}
