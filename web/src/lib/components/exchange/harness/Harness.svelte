<script lang="ts">
	// The export and import dialogs alone, over a library made up here that
	// stays in this page: ?words=200000 makes its book that long, and ?dark
	// shows them in the dark colors. ?desktop=local or server is as the desktop
	// app shows them, with a stand-in for it.
	import { onMount } from 'svelte';
	import type { JSONContent } from '@tiptap/core';
	import type { BookSection, ImportedPages, SectionKind, SectionRole } from '../../../book/types';
	import { engine } from '../../../sync/engine.svelte';
	import Toaster from '../../Toaster.svelte';
	import type { BibleTarget } from '../bibleTarget';
	import ExportDialog from '../ExportDialog.svelte';
	import ExportLibraryDialog from '../ExportLibraryDialog.svelte';
	import ImportBibleDialog from '../ImportBibleDialog.svelte';
	import ImportBookDialog from '../ImportBookDialog.svelte';
	import FolderDialog from '../FolderDialog.svelte';
	import { TestApp } from '../../../markdownFolder/testApp';
	import { keepFolders, TIMES } from '../../../markdownFolder/folders.svelte';
	import { forgetMade } from '../../../markdownFolder/made.svelte';
	import { updateSection } from '../../../sync/data';
	import { bookOfProject } from '../projectBook';
	import { saveBook } from '../saveBook';

	const ws = 'w';
	const query = new URLSearchParams(location.search);
	let open = $state<
		'export' | 'chapter' | 'import' | 'into' | 'bible' | 'library' | 'folder' | null
	>(null);
	let projectId = $state('');
	let chapterId = $state('');
	let done = $state('');

	const doc = (...texts: string[]): JSONContent => ({
		type: 'doc',
		content: texts.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] }))
	});
	const make = (
		kind: SectionKind,
		title: string,
		more: Partial<BookSection> & { role?: SectionRole } = {}
	): BookSection => ({
		id: title,
		kind,
		role: '',
		title,
		numbered: !more.role && (kind === 'part' || kind === 'chapter'),
		included: true,
		body: { type: 'doc', content: [{ type: 'paragraph' }] },
		children: [],
		...more
	});
	const LINE =
		'The tide had gone out in the night and left the harbor to the gulls, who were loud about it. ';
	/** About 200 words. */
	const paragraph = (n: number) => `${n}. ${LINE.repeat(10)}`.trim();

	function sections(words: number): BookSection[] {
		const chapters = Math.max(3, Math.round(words / 4000));
		const each = Math.max(1, Math.round(words / chapters / 2 / 190));
		const texts = (from: number) =>
			doc(...Array.from({ length: each }, (_, i) => paragraph(from + i)));
		return [
			make('matter', '', { role: 'dedication', body: doc('For the lamp keepers') }),
			...Array.from({ length: chapters }, (_, c) =>
				make('chapter', c === 0 ? 'The Missing Line' : `Chapter title ${c + 1}`, {
					children: [
						make('scene', `Morning ${c + 1}`, { body: texts(c * 2 * each) }),
						make('scene', `Evening ${c + 1}`, { body: texts((c * 2 + 1) * each) })
					]
				})
			),
			make('chapter', 'Cut chapter', { included: false, body: doc('Never to be seen') }),
			make('matter', '', { role: 'acknowledgments', body: doc('Thanks to the gulls') })
		];
	}

	onMount(async () => {
		if (query.has('dark')) document.documentElement.dataset.scheme = 'dark';
		engine.sample(ws, []);
		const saved = await saveBook(
			ws,
			{
				title: 'The Tide Clerk',
				author: 'Wren Aldous',
				sections: sections(Number(query.get('words') ?? 3000)),
				files: [],
				notices: []
			},
			{ kind: 'new', fields: { name: 'The Tide Clerk', type: 'novel', authorName: 'Wren Aldous' } }
		);
		chapterId = engine
			.replica(ws)!
			.sections(saved.projectId)
			.find((s) => s.kind === 'chapter')!.id;
		projectId = saved.projectId;
		if (desktop) {
			app.local = desktop === 'local';
			// On a server, this one is somebody else's.
			if (!app.local) forgetMade(projectId);
			app.allowed = app.local || null;
			app.answer = desktop !== 'refused';
			Object.assign(window, { __TAURI_INTERNALS__: app.internals });
			Object.assign(TIMES, { look: 50, settle: 200 });
			keepFolders();
		}
	});
	const desktop = query.get('desktop');
	const app = new TestApp();

	const projects = $derived(projectId ? engine.replica(ws)!.projects() : []);

	/** A bible that keeps nothing but what it was given, slowly enough to be stopped. */
	const bible: BibleTarget = {
		name: 'the compendium',
		async save(pages: ImportedPages, { signal, onProgress }) {
			for (let i = 0; i < 4; i++) {
				onProgress(i / 4);
				await new Promise((r) => setTimeout(r, 40));
				signal.throwIfAborted();
			}
			done = `bible: ${pages.pages.map((p) => p.path).join(' ')}`;
			return { notices: [], undo: async () => void (done = 'bible: undone') };
		}
	};

	let longest = 0;
	let last = performance.now();
	setInterval(() => {
		const now = performance.now();
		longest = Math.max(longest, now - last);
		last = now;
	}, 10);

	Object.assign(window, {
		exchange: {
			/** The longest the page went without an answer since this was last asked, in milliseconds. */
			stalled: () => {
				const was = longest;
				longest = 0;
				return was;
			},
			/** The files in the Markdown folder. */
			folder: () => Object.fromEntries(app.of(projectId).files),
			/** What was asked of the desktop app. */
			asked: () => app.calls,
			change: (title: string) => updateSection(ws, chapterId, { title }),
			/** Somebody deletes the folder. */
			remove: () => app.of(projectId).files.clear(),
			/** A project's book, as an export would read it. */
			read: async (name: string) => {
				const p = engine
					.replica(ws)!
					.projects()
					.find((x) => x.name === name)!;
				return (await bookOfProject(ws, p.id)).sections;
			}
		}
	});
</script>

<main>
	<h1>Export and import</h1>
	{#if projectId}
		<p>
			<button onclick={() => (open = 'export')}>Export</button>
			<button onclick={() => (open = 'chapter')}>Export the first chapter</button>
			<button onclick={() => (open = 'import')}>Import</button>
			<button onclick={() => (open = 'into')}>Import into the project</button>
			<button onclick={() => (open = 'bible')}>Import into the compendium</button>
			<button onclick={() => (open = 'library')}>Export the library</button>
			{#if desktop}<button onclick={() => (open = 'folder')}>Markdown folder</button>{/if}
		</p>
	{/if}
	<ul aria-label="Projects">
		{#each projects as p (p.id)}
			<li>{p.name}: {engine.replica(ws)!.sections(p.id).length} sections</li>
		{/each}
	</ul>
	<output>{done}</output>
</main>
{#if open === 'export'}
	<ExportDialog {ws} {projectId} onclose={() => (open = null)} />
{:else if open === 'chapter'}
	<ExportDialog {ws} {projectId} sections={[chapterId]} onclose={() => (open = null)} />
{:else if open === 'import' || open === 'into'}
	<ImportBookDialog
		{ws}
		projectId={open === 'into' ? projectId : undefined}
		onclose={() => (open = null)}
		ondone={(id) => ((done = 'imported'), (projectId = id))}
	/>
{:else if open === 'folder'}
	<FolderDialog project={projects.find((p) => p.id === projectId)!} onclose={() => (open = null)} />
{:else if open === 'library'}
	<ExportLibraryDialog {ws} name="My books" onclose={() => (open = null)} />
{:else if open === 'bible'}
	<ImportBibleDialog target={bible} onclose={() => (open = null)} />
{/if}
<Toaster />
