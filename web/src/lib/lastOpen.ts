// The section last open in each project, and the project last open in each
// library: for Resume writing, and so a project opens where it was left.
// Kept on this device, since another one may be somewhere else in the book.

const KEY = 'preston.lastOpen';
/** How many projects are remembered, the latest of them. */
const KEEP = 200;

interface Open {
	/** The project last open in each library. */
	project: Record<string, string>;
	/** The section last open in each project, the latest last. */
	section: Record<string, string>;
}

const strings = (v: unknown): Record<string, string> =>
	v && typeof v === 'object' && !Array.isArray(v)
		? Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'string'))
		: {};

function read(): Open {
	try {
		const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Open> | null;
		return { project: strings(v?.project), section: strings(v?.section) };
	} catch {
		return { project: {}, section: {} };
	}
}

/** Notes that a section is open. */
export function noteOpen(ws: string, projectId: string, sectionId: string): void {
	const open = read();
	open.project[ws] = projectId;
	delete open.section[projectId];
	open.section[projectId] = sectionId;
	const section = Object.fromEntries(Object.entries(open.section).slice(-KEEP));
	try {
		localStorage.setItem(KEY, JSON.stringify({ project: open.project, section }));
	} catch {
		// Not remembered, then.
	}
}

/** The section a project was left at, or null. */
export const lastSection = (projectId: string): string | null => read().section[projectId] ?? null;

/** The project and section last open in a library, or null. */
export function lastOpen(ws: string): { projectId: string; sectionId: string } | null {
	const open = read();
	const projectId = open.project[ws];
	const sectionId = projectId ? open.section[projectId] : undefined;
	return projectId && sectionId ? { projectId, sectionId } : null;
}
