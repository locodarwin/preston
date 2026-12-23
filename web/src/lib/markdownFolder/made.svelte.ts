// What the rest of the app knows of the Markdown folder without loading what
// writes it: whether there can be one, and the projects made on this computer,
// whose folder is on from the start.
import { isDesktop } from '../desktop';
import { onSignOut } from '../forgetting';

/**
 * Whether the desktop app has said that it keeps one: an older one doesn't, nor does a
 * browser. And whether there are files of this place's in it.
 */
export const folderApp = $state({ known: false, hasFiles: false });

/** Where the projects made here wait for the first look, which a page loaded again still has to take. */
const KEY = 'preston-made-here';
const MOST = 200;

function waiting(): string[] {
	try {
		const ids: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
		return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [];
	} catch {
		return [];
	}
}
function wait(ids: string[]) {
	try {
		if (ids.length) localStorage.setItem(KEY, JSON.stringify(ids.slice(-MOST)));
		else localStorage.removeItem(KEY);
	} catch {
		// Storage is full or blocked: the folder is off until somebody turns it on.
	}
}

/** Notes a project just made here (sync/data.ts, createProject), in the desktop app. */
export function madeHere(projectId: string): void {
	if (isDesktop()) wait([...waiting(), projectId]);
}

/** Whether a project was made here and its folder has not been turned on for that yet. */
export const isMadeHere = (projectId: string): boolean => waiting().includes(projectId);

export const forgetMade = (projectId: string): void =>
	wait(waiting().filter((id) => id !== projectId));

/** Those of the last person are none of the next one's. */
onSignOut(() => wait([]));
