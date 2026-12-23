import { untrack } from 'svelte';

/** The project dialog: a new one, in a series perhaps, or the details of one there is. */
export type ProjectForm = { id: string } | { seriesId: string | null };
/** The series dialog: a new one, or one there is. */
export type SeriesForm = { id: string } | Record<string, never>;
/** The draft dialog: a new draft of a project's book, or the name and note of one there is. */
export type DraftForm = { id: string } | { projectId: string };

// Which overlay is open: the command palette, the shortcut help, or the
// dialog for a project, a series, who a project is shared with, or a book
// going out or coming in. One at a time.
class UI {
	overlay = $state<
		| null
		| 'palette'
		| 'help'
		| 'project'
		| 'series'
		| 'share'
		| 'export'
		| 'export-library'
		| 'import'
		| 'folder'
		| 'draft'
	>(null);
	project = $state.raw<ProjectForm>({ seriesId: null });
	series = $state.raw<SeriesForm>({});
	/** The project the share dialog is about. */
	sharing = $state('');
	/** Where the import dialog offers to put a book: a project there is, or a new one in a series. */
	importing = $state.raw<{ projectId?: string; seriesId?: string | null }>({});
	/** The project the export dialog is about, and the sections it starts with. */
	exporting = $state.raw<{ projectId: string; sections?: string[] }>({ projectId: '' });

	draft = $state.raw<DraftForm>({ projectId: '' });
	/** The history a menu or the palette asked for, until the project's page has opened it. */
	history = $state.raw<{
		projectId: string;
		tab: 'scene' | 'drafts';
		sectionId?: string;
	} | null>(null);

	/** The project the Markdown folder's dialog is about, in the desktop app. */
	foldering = $state('');

	open(which: 'palette' | 'help' | 'export-library') {
		this.overlay = which;
	}

	/** Asks for a new project, in a series when one is given. */
	newProject(seriesId: string | null = null) {
		this.project = { seriesId };
		this.overlay = 'project';
	}

	editProject(id: string) {
		this.project = { id };
		this.overlay = 'project';
	}

	shareProject(id: string) {
		this.sharing = id;
		this.overlay = 'share';
	}

	/** Asks how to export a project: the whole of it, or the sections given. */
	exportProject(projectId: string, sections?: string[]) {
		this.exporting = { projectId, sections };
		this.overlay = 'export';
	}

	/** Asks for the name of a new draft of a project's book. */
	saveDraft(projectId: string) {
		this.draft = { projectId };
		this.overlay = 'draft';
	}

	/** Asks for another name or note for a draft. */
	editDraft(id: string) {
		this.draft = { id };
		this.overlay = 'draft';
	}

	/** Shows the earlier versions of a section of the project that is open, or the book's drafts. */
	showHistory(projectId: string, tab: 'scene' | 'drafts', sectionId?: string) {
		this.history = { projectId, tab, sectionId };
	}

	/** Shows whether a project has a Markdown folder on this computer. */
	markdownFolder(projectId: string) {
		this.foldering = projectId;
		this.overlay = 'folder';
	}

	/** Asks for a file to import, into a project, or as a new one, in a series perhaps. */
	importBook(into: { projectId?: string; seriesId?: string | null } = {}) {
		this.importing = into;
		this.overlay = 'import';
	}

	newSeries() {
		this.series = {};
		this.overlay = 'series';
	}

	editSeries(id: string) {
		this.series = { id };
		this.overlay = 'series';
	}

	close() {
		this.overlay = null;
	}
}

export const ui = new UI();

/** True when a key press belongs to whatever the person is typing in. */
export function typing(e: KeyboardEvent): boolean {
	const t = e.target as HTMLElement | null;
	const field = t?.closest('input, textarea, select, [contenteditable="true"]');
	// For a frame after a dialog closes, the field in it still has the keys.
	return Boolean(field && !field.closest('dialog:not([open])'));
}

// What the phone's frame shows around a page: the top bar and the tab bar
// (the app layout draws them). A page that needs the whole screen (an open
// file, say) asks for it; the call returns what puts it back, so
// `$effect(() => immersive())` holds it while the component lives. Counted,
// so two parts asking at once both have to let go, and untracked, so an
// effect that asks doesn't run again on its own change. Only a phone
// (max-width: 720px) reads it. Kept here, in a module every page loads, so
// the lazy parts that ask cost no chunk.
let wholeScreen = $state(0);

export const phoneChrome = {
	/** Whether a page has the whole screen: no top bar or tabs. */
	get immersive() {
		return wholeScreen > 0;
	}
};

/** Counts one ask on a counter, and returns what takes it back, once. */
function hold(add: (n: number) => void): () => void {
	untrack(() => add(1));
	let done = false;
	return () => {
		if (!done) untrack(() => add(-1));
		done = true;
	};
}

/** Gives the page the whole screen until the returned function is called. */
export function immersive(): () => void {
	return hold((n) => (wholeScreen += n));
}
