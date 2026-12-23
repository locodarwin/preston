<script lang="ts">
	// A comment's box: the notes' editor with what a comment may hold
	// (docs/comments.ts), and the notes' formatting bar and menus (DocTools),
	// where `@` mentions someone and `/note` refers to a note. What is typed as Markdown (**bold**, "- ", "1. ", "[ ] ", "> ",
	// "```") turns into what it makes, as in the notes. A pasted or dropped
	// image goes into the note's files and shows in the comment
	// (docs/imageInput.ts). Loaded only when shown.
	import type { Editor } from '@tiptap/core';
	import { untrack, type Component } from 'svelte';
	import '../../styles/doctext.css';
	import '../../styles/commenttext.css';
	import type { Person } from '../../mentions';
	import type { DocToolsApi } from '../../docs/toolbar';
	import type { LinkTarget } from '../../links';
	import { draftAt, keepDraft, type DraftPlace } from '../../sync/commentDrafts';
	import { openText } from '../../sync/openTexts';
	import { session } from '../../session.svelte';
	import { imageShows, type ReferenceSource } from './commentSources';

	interface Props {
		ws: string;
		/** The note the comment is on. */
		noteId: string;
		/** The Markdown to start from: the comment being edited. */
		initial?: string;
		/** The box's name for screen readers: "New comment", "Edit comment". */
		label: string;
		placeholder?: string;
		/** Who can be mentioned. */
		people: Person[];
		/** What `/note` finds. */
		references: ReferenceSource;
		/** A note's title now, if this person can open it: what a reference shows. */
		titleOf?: (target: LinkTarget) => string | undefined;
		/** A note's heading now, by the slug a link to it ends with. */
		sectionOf?: (noteId: string, slug: string) => string | undefined;
		autofocus?: boolean;
		/** Whether the box holds nothing, once it has drawn. */
		empty?: boolean;
		/** Ctrl+Enter (Command+Enter on a Mac): send. */
		onsend?: () => void;
		/** Escape, when no menu is open: drop what was written. */
		onescape?: () => void;
		/** What is being written, for the device to keep until it is posted (commentDrafts.ts). */
		keep?: DraftPlace;
	}

	let {
		ws,
		noteId,
		initial = '',
		label,
		placeholder = '',
		people,
		references,
		titleOf = () => undefined,
		sectionOf,
		autofocus = false,
		// eslint-disable-next-line no-useless-assignment -- read by the parent, through bind:empty
		empty = $bindable(true),
		onsend,
		onescape,
		keep
	}: Props = $props();

	let element = $state<HTMLDivElement>();
	let frame = $state<HTMLDivElement>();
	let editor: Editor | undefined;
	let shownEditor = $state.raw<Editor>();
	let Tools = $state.raw<Component<Record<string, unknown>, DocToolsApi>>();
	let tools = $state<DocToolsApi>();
	let version = $state(0);
	let focused = $state(false);
	let lib: typeof import('../../docs/comments') | undefined;

	/**
	 * The box's document as a comment stores it: names typed out in full made
	 * mentions, and references without their titles.
	 */
	function stored() {
		if (!editor || editor.isDestroyed || editor.isEmpty || !lib) return null;
		return lib.storeReferences(
			lib.mentionTyped(
				editor.getJSON(),
				untrack(() => people)
			)
		);
	}

	/** The comment as Markdown, as it is stored; empty for an empty box. */
	export function markdown(): string {
		const doc = stored();
		return doc && lib ? lib.serializeComment(doc) : '';
	}

	/** Whether the box says what a stored comment says, so that saving it would change nothing. */
	export function unchanged(body: string): boolean {
		const doc = stored();
		return !!doc && !!lib && lib.sameComment(doc, lib.parseComment(body));
	}

	/** Empties the box, ready for the next comment. */
	export function clear() {
		if (editor && !editor.isDestroyed) editor.commands.clearContent(true);
		drop();
	}

	// What is in the box is kept on the device a moment after the last key, and at once
	// when the box or the page goes. The place is the one it was opened for: by the
	// time it goes, another note may be showing.
	const place = untrack(() => {
		const user = session.user?.id;
		return keep && user ? { user, ws, note: noteId, ...keep } : null;
	});
	const start = untrack(() => initial);
	let keeping: ReturnType<typeof setTimeout> | undefined;
	function keepNow() {
		if (keeping === undefined || !place) return;
		clearTimeout(keeping);
		keeping = undefined;
		keepDraft(place, start && unchanged(start) ? '' : markdown());
	}
	/** Forgets what was kept: it is posted, or not wanted. */
	export function drop() {
		clearTimeout(keeping);
		keeping = undefined;
		if (place) keepDraft(place, '');
	}
	$effect(() => openText({ save: keepNow }));

	export function focus() {
		editor?.commands.focus('end');
	}

	/** Whether a key sends the comment: Ctrl+Enter, or Cmd+Enter on a Mac. */
	const sends = (e: KeyboardEvent) =>
		e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey;

	$effect(() => {
		if (!element) return;
		const el = element;
		let made: Editor | undefined;
		let destroyed = false;
		void Promise.all([
			import('@tiptap/core'),
			import('../../docs/ownMarkdown'),
			import('@tiptap/extensions'),
			import('../../docs/comments'),
			import('../doc/DocTools.svelte'),
			import('../../docs/imageInput'),
			import('../../docs/imageView'),
			import('../../docs/readCursor')
		]).then(
			([
				{ Editor },
				{ editorMarkdown },
				{ Placeholder },
				comments,
				{ default: DocTools },
				{ ImageInput },
				{ imageView },
				{ FreshCursor }
			]) => {
				if (destroyed) return;
				lib = comments;
				// Read as a comment shows (its words alone when it can't be read as
				// Markdown), its references with the titles this person may see.
				const shown = comments.labelReferences(
					comments.imagesShown(
						comments.parseComment((place && draftAt(place)) || start),
						imageShows(
							ws,
							untrack(() => noteId)
						)
					),
					(target, href, words) =>
						comments.referenceWords(
							target,
							href,
							words,
							untrack(() => titleOf),
							untrack(() => sectionOf)
						) ?? 'a note'
				);
				made = editor = new Editor({
					element: el,
					extensions: [
						...comments.commentExtensions({ image: imageView }),
						editorMarkdown(comments.commentMarked()),
						// Pasted or dropped images go to the note's files.
						ImageInput.configure({ ws, noteId: untrack(() => noteId) }),
						Placeholder.configure({ placeholder: untrack(() => placeholder) }),
						FreshCursor
					],
					content: shown,
					editorProps: {
						attributes: {
							'aria-label': untrack(() => label),
							role: 'textbox',
							'aria-multiline': 'true',
							class: 'comment-body doc-text comment-text'
						},
						// Chrome on Android gives handleKeyDown no Enter, since a keyboard on the
						// screen sends confused ones. This hears of every key first.
						handleDOMEvents: {
							keydown: (view, e) => {
								if (!sends(e) || !/Android/.test(navigator.userAgent)) return false;
								e.preventDefault();
								// A word still being composed, as nearly every word is there, is read first.
								(
									view as unknown as { domObserver: { forceFlush(): void } }
								).domObserver.forceFlush();
								onsend?.();
								return true;
							}
						},
						handleKeyDown: (_view, e) => {
							if (tools?.keydown(e)) return true;
							if (sends(e)) {
								e.preventDefault();
								onsend?.();
								return true;
							}
							if (e.key === 'Escape' && onescape && !e.defaultPrevented) {
								e.preventDefault();
								onescape();
								return true;
							}
							return false;
						}
					},
					onTransaction: ({ editor: ed, transaction }) => {
						version++;
						empty = ed.isEmpty;
						if (!transaction.docChanged || !place) return;
						clearTimeout(keeping);
						keeping = setTimeout(keepNow, 300);
					},
					onFocus: () => (focused = true),
					onBlur: () => (focused = false)
				});
				empty = made.isEmpty;
				Tools = DocTools as never;
				shownEditor = made;
				if (untrack(() => autofocus)) made.commands.focus('end');
			}
		);
		return () => {
			destroyed = true;
			keepNow();
			if (editor === made) editor = undefined;
			if (shownEditor === made) shownEditor = undefined;
			focused = false;
			made?.destroy();
		};
	});
</script>

<div class="frame" bind:this={frame}>
	<div class="box" bind:this={element}></div>
	{#if Tools && shownEditor && frame}
		<Tools
			bind:this={tools}
			{ws}
			{noteId}
			editor={shownEditor}
			{version}
			{focused}
			{frame}
			comment={{ people, references }}
		/>
	{/if}
</div>

<style>
	/* The bar and the menus are placed inside this. */
	.frame {
		position: relative;
	}
	/* Two lines at least, as the box was, so a placeholder that wraps fits. */
	.box :global(.comment-body) {
		min-height: calc(3em + 2 * var(--space-2) + 2px);
		max-height: 60vh;
		overflow-y: auto;
		padding: calc(var(--space-2) - 1px);
		border: var(--border-width) solid var(--border-strong);
		border-radius: var(--radius-md);
		background: var(--surface-0);
		color: var(--text-primary);
		outline: none;
	}
	/* A border and a ring inside it, two pixels of accent in all. */
	.box :global(.comment-body:focus) {
		border-color: var(--accent);
		box-shadow: inset 0 0 0 1px var(--accent);
	}
	.box :global(p.is-editor-empty:first-child::before) {
		content: attr(data-placeholder);
		float: left;
		height: 0;
		color: var(--text-muted);
		pointer-events: none;
	}
</style>
