<script lang="ts">
	// A live document in the editor: a note's body, a Yjs document that merges what everyone types (lib/sync/docs.ts),
	// with the others who have it open shown by their faces and cursors.
	// Text from before live documents shows as it is until the server has
	// made its document, which arrives with the next sync. In the Markdown
	// view the document is edited as Markdown, which goes into it as an
	// edit like any other.
	import type { Editor } from '@tiptap/core';
	import { goto } from '$app/navigation';
	import { untrack, type Component } from 'svelte';
	import '../../styles/doctext.css';
	import { DRAFT, REDRAW_PINS } from '../../docs/commentPins.svelte';
	import { openLink } from '../../desktop';
	import { linksIn, linkTarget } from '../../links';
	import { session } from '../../session.svelte';
	import type { CommentPins } from '../../docs/commentPins.svelte';
	import { handedTo, handOn, HeldCursor } from '../../docs/heldCursor';
	import type { LiveDoc } from '../../sync/docs';
	import type { OpenDoc } from '../../sync/openDoc';
	import { saysNothing } from '../../sync/blankNotes';
	import { docKey, editable, FRAGMENT } from '../../sync/liveBody';
	import { arriving } from '../../docs/arriving.svelte';
	import { openText, Steady } from '../../sync/openTexts';
	import { engine } from '../../sync/engine.svelte';
	import { resetsNow, resetsOf } from '../../sync/docResets.svelte';
	import { PALETTE } from '../../theme/palette';
	import Avatar from '../Avatar.svelte';
	import type { TextPlace } from '../notes/fresh.svelte';
	import type { ShownPlace } from '../../find/unlinked';
	import type { MarkdownCopy } from '../../docs/markdownCopy';
	import type { DocToolsApi, ToolbarParts } from '../../docs/toolbar';
	import type { NoteSpelling } from './spelling';
	import { preferences } from '../../preferences.svelte';
	import { part } from '../../part';

	interface Props {
		ws: string;
		/** The note it is the text of. */
		noteId: string;
		/** The document as Markdown, rendered by the server. */
		markdown: string;
		/** The editor's name for screen readers: "Note". */
		label: string;
		placeholder: string;
		/** A note's body, with a note's type; anything else is smaller. */
		note?: boolean;
		/** Shows the document as Markdown, to edit as text. */
		source?: boolean;
		/** Who else has the document open: their user IDs. */
		here?: string[];
		/** Whether the line of faces shows above the editor (a note shows them in its bar). */
		showHere?: boolean;
		/** The comments pinned to its text: a note's. */
		pins?: CommentPins;
		/** Whether the document is empty, once it has drawn. */
		empty?: boolean;
		/** Shown as it is, and the Markdown view read-only: a locked note, or one its reader may not change. */
		locked?: boolean;
		/** Whether a comment can be begun on its words; as `locked` has it, when left out. */
		commentable?: boolean;
		/** What a day not written in yet starts with, as a Yjs update (daily/start.ts). */
		begin?: string | null;
		/** Only shown inside something else: with nothing that a note open by itself has around it. */
		framed?: boolean;
		/** The notes this one is shown in, from the outermost. */
		inside?: string[];
		/** Hears that the document has drawn and takes what is typed. */
		onready?: () => void;
		/** Hears Escape in the text, once no menu, list or bar there is open to take it. */
		onescape?: () => void;
		/** Opens a note that a link leads to; by itself, when left out. */
		onnote?: (id: string) => void;
	}

	let {
		ws,
		noteId,
		markdown,
		label,
		placeholder,
		note = false,
		source = $bindable(false),
		here = $bindable([]),
		showHere = true,
		pins,
		// eslint-disable-next-line no-useless-assignment -- read by the note, through bind:empty
		empty = $bindable(false),
		locked = false,
		commentable = !locked,
		begin = null,
		framed = false,
		inside = [],
		onready,
		onescape,
		onnote
	}: Props = $props();

	/** Fills an empty document with Markdown, as an edit; false if it holds anything. */
	export function fill(md: string): boolean {
		if (locked || !editor || editor.isDestroyed || !editor.isEmpty) return false;
		return editor.commands.setContent(md, { contentType: 'markdown' });
	}

	/** Sends what has been typed and not yet sent, as before a lock. */
	export async function flush() {
		apply();
		await doc?.flush();
	}

	// Whoever reads the rows, or asks the server about them, has what was typed saved
	// first, and so does whoever closes the note.
	$effect(() => openText({ save: () => void flush() }));

	/** Takes in the rows made since the editor last looked, now rather than in a moment. */
	export function catchUp() {
		doc?.sync(rows);
	}

	/**
	 * Goes on from what this person typed in the note before this editor was there:
	 * the Yjs client it was typed as, and what of it is in no row yet.
	 */
	export function adopt(client: number, left: string | null) {
		doc?.clients.add(client);
		if (left) doc?.write(left);
	}

	/** Whether there is no word and nothing else in the document; null until it has drawn. */
	export function isBlank(): boolean | null {
		return doc ? saysNothing(doc.ydoc) : null;
	}

	/** Where the cursor is, as a position in the document. */
	export function cursorAt(): number | null {
		return editor && !editor.isDestroyed ? editor.state.selection.head : null;
	}

	/**
	 * Puts the cursor in the text: at a position, or with one or two places in its
	 * paragraphs, counted from the first, at the letters there.
	 */
	export function focusAt(at: number | TextPlace[]) {
		const ed = editor;
		if (!ed || ed.isDestroyed) return;
		const { doc, tr } = ed.state;
		const positions =
			typeof at === 'number'
				? [at]
				: at.map(({ line, letter }) => {
						let pos = 1;
						const last = Math.min(line, doc.childCount - 1);
						for (let i = 0; i < last; i++) pos += doc.child(i).nodeSize;
						return pos + Math.min(letter, doc.child(last).content.size);
					});
		const [anchor, head = anchor] = positions.map((p) =>
			doc.resolve(Math.max(0, Math.min(p, doc.content.size)))
		);
		ed.view.dispatch(tr.setSelection(textSelection!.between(anchor, head)).scrollIntoView());
		ed.view.focus();
	}
	let textSelection: typeof import('@tiptap/pm/state').TextSelection | undefined;

	/** Goes to some words in the text and marks them; false when they are not there, or not yet. */
	export async function showWords(words: string[], place?: ShownPlace): Promise<boolean> {
		if (!editor || source) return false;
		const { showWords } = await import('../../docs/wordsAt');
		return !!editor && !editor.isDestroyed && showWords(editor, words, place);
	}

	/** The open editor, for what works on its text from outside; none while it shows as Markdown. */
	export function open(): Editor | undefined {
		return source ? undefined : shownEditor;
	}

	/** Begins a voice note where the cursor is. */
	export function record() {
		tools?.insert('voice');
	}

	/** The document as it stands, as Markdown; null until it has drawn. */
	export function currentMarkdown(): string | null {
		return editor && !editor.isDestroyed ? editor.getMarkdown() : null;
	}

	/** Empties the document, as an edit. */
	export function clear() {
		if (!locked && editor && !editor.isDestroyed) editor.commands.clearContent();
	}

	/** The note's own font and size, which its first block keeps (docs/formatting.ts). */
	let style = $state<{ font: string | null; size: string | null }>({ font: null, size: null });
	export function noteStyle() {
		return style;
	}

	/** Gives the note its own font and size, or takes them away, as an edit. */
	export function setNoteStyle(font: string | null, size: string | null) {
		const ed = editor;
		if (locked || !ed || ed.isDestroyed) return;
		const { state } = ed;
		let at = -1;
		state.doc.forEach((n, pos) => {
			if (at < 0 && n.type.name === 'noteStyle') at = pos;
		});
		const tr = state.tr;
		if (!font && !size) {
			if (at >= 0) tr.delete(at, at + 1);
		} else if (at >= 0) tr.setNodeMarkup(at, undefined, { font, size });
		else tr.insert(0, state.schema.nodes.noteStyle.create({ font, size }));
		ed.view.dispatch(tr);
	}
	let stacks: Record<string, string> = {};
	let noteScale: Record<string, number> = {};
	/** The first note style in a document, if it has one. */
	function styleOf(ed: Editor) {
		let found: { font: string | null; size: string | null } = { font: null, size: null };
		let seen = false;
		ed.state.doc.forEach((n) => {
			if (!seen && n.type.name === 'noteStyle') {
				seen = true;
				found = { font: n.attrs.font ?? null, size: n.attrs.size ?? null };
			}
		});
		if (found.font !== style.font || found.size !== style.size) style = found;
	}
	const docFont = $derived(style.font ? stacks[style.font] : undefined);
	const docSize = $derived(style.size ? String(noteScale[style.size] ?? 1) : undefined);
	const rows = $derived(engine.replica(ws)?.noteUpdates(noteId) ?? []);
	// Whether the document can be drawn from its rows here (with its comment
	// highlights), rather than from the Markdown as it is.
	const drawable = $derived(editable(markdown, rows));
	// A locked note shows as it is, read-only, until it is unlocked.
	const live = $derived(!locked && drawable);
	// Typing the server refused and the device took back: the document is
	// built again from its rows.
	const resets = $derived(resetsOf(docKey(noteId)));
	// Where the cursor was as the editor went, for someone who was writing: then, or as
	// the note is locked.
	let cursor: HeldCursor | undefined;
	function holdCursor(key: string, ed: Editor) {
		cursor?.done();
		const { selection, doc } = ed.state;
		const held = new HeldCursor(key, selection.head, doc, () => {
			if (cursor === held) cursor = undefined;
		});
		cursor = held;
	}
	let element = $state<HTMLDivElement>();
	let frame = $state<HTMLDivElement>();
	let doc: LiveDoc | undefined;
	let editor: Editor | undefined;
	let spelling = $state.raw<NoteSpelling>();
	// The editor's tools (the formatting bar, the / menu, images), loaded
	// with it; version follows the editor's state for them.
	let shownEditor = $state.raw<Editor>();
	let Tools = $state.raw<Component<Record<string, unknown>, DocToolsApi>>();
	let tools = $state<DocToolsApi>();
	// A note's toolbar, loaded with the tools; NoteView shows it in the
	// note's bar (toolbar()), and Alt+F10 goes to it (toolbarFocus).
	let Toolbar = $state.raw<Component<Record<string, unknown>>>();
	let toolbarFocus: (() => boolean) | null = null;

	/**
	 * What a note's toolbar needs, once the editor and its tools have
	 * loaded; null before, for anything but a note, and while the note shows
	 * as Markdown.
	 */
	export function toolbar(): ToolbarParts | null {
		if (!Toolbar || !shownEditor || !tools || source) return null;
		return {
			Toolbar,
			editor: shownEditor,
			version,
			focused,
			tools,
			register: (focus) => (toolbarFocus = focus)
		};
	}
	let version = $state(0);
	let focused = $state(false);
	const people = $derived(
		here.filter((id) => id !== session.user?.id).map((id) => ({ id, ...session.personOf(ws, id) }))
	);

	/** What to say after a link to a note that no longer leads there. */
	function noteFor(href: string): string | null {
		const t = linkTarget(href);
		const r = engine.replica(ws);
		if (!t || !r) return null;
		const row = r.get(t.kind, t.id);
		if (!row) return 'Not available here';
		if (row.values.deleted_at != null) return 'In the trash';
		return null;
	}

	// The start of the note that the pointer rests on a link to.
	let peek = $state.raw<{ by: HTMLElement; id: string } | null>(null);
	let peekGoes: ReturnType<typeof setTimeout> | undefined;
	function rest(link: HTMLElement | null) {
		clearTimeout(peekGoes);
		// Long enough to get from the link to the card.
		if (!link) return void (peekGoes = setTimeout(() => (peek = null), 200));
		const href = link.getAttribute('href') ?? '';
		const t = linkTarget(href);
		peek = t && t.id !== noteId && !noteFor(href) ? { by: link, id: t.id } : null;
	}

	/** The part of a link's address, after the #, that names the paragraph the cursor is in. */
	export async function paragraph(): Promise<string | null> {
		const { paragraphHash } = await import('../../docs/paragraphLink');
		const editor = open();
		if (!editor || editor.isDestroyed) return null;
		// In a note that is only read the editor doesn't follow what is picked in it.
		const at = getSelection()?.anchorNode;
		const { view, state } = editor;
		const pos = at && view.dom.contains(at) ? view.posAtDOM(at, 0) : state.selection.from;
		return paragraphHash(editor, pos);
	}
	/** Goes to the paragraph that a link names. False while there is no text, or when it is gone. */
	export async function showParagraph(hash: string): Promise<boolean> {
		const [{ findParagraph }, { showSpan }] = await Promise.all([
			import('../../docs/paragraphLink'),
			import('../../docs/wordsAt')
		]);
		const editor = open();
		const at = editor && !editor.isDestroyed && findParagraph(editor, hash);
		if (at) showSpan(editor, at);
		return !!at;
	}

	/** Folds the text under the heading the cursor is at, or shows it. */
	export async function fold(): Promise<boolean> {
		const { foldHere } = await import('../../docs/headingFolds');
		return !!shownEditor && !source && foldHere(shownEditor);
	}

	/** Follows a link: a note in place, anything else in a new tab. */
	function follow(href: string, text: string) {
		const t = linkTarget(href);
		if (t && onnote && !href.includes('#')) onnote(t.id);
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- an address made by noteHref
		else if (t) void goto(href);
		else openLink(href, text);
	}

	// The notes after links follow what they point at: when a linked note goes to
	// the trash, or out of sight, they are drawn again.
	const notes = $derived(
		linksIn(markdown)
			.map((id) => `${id}:${noteFor(`/notes?note=${id}`) ?? ''}`)
			.join()
	);

	/** A person's color for their cursor: one of the palette, the same everywhere. */
	function colorOf(id: string): string {
		let h = 0;
		for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
		return PALETTE[h % PALETTE.length];
	}

	/** Another person's cursor: a line in their color with their name. */
	function caret(user: Record<string, unknown>): HTMLElement {
		const id = typeof user.id === 'string' ? user.id : '';
		const el = document.createElement('span');
		el.className = 'peer-caret';
		// A name in the middle of the text would be read as if typed; the
		// faces say who is here.
		el.setAttribute('aria-hidden', 'true');
		// One's own cursor in another window is not drawn.
		if (id && id === session.user?.id) {
			el.hidden = true;
			return el;
		}
		el.style.setProperty('--peer', `var(--palette-${colorOf(id)})`);
		const name = document.createElement('span');
		name.className = 'peer-name';
		// Drawn by the style: as text, a click beside it could put the browser's
		// selection in the name, and what was typed next would go nowhere.
		name.dataset.name = id ? session.personOf(ws, id).name : 'Someone';
		el.append(name);
		return el;
	}

	// Whether the note is being closed. Before the editor's own effect, so that it is known there.
	let leaving = false;
	$effect(() => () => (leaving = true));

	// The editor loads only when a document opens, so it never weighs on
	// the app's first load. One document per page: another builds
	// another, and closing sends what was typed.
	// A locked note is drawn from its rows too, so its comments' highlights
	// show, but read-only: nothing typed, no tools, no cursors, and its
	// document sends nothing.
	$effect(() => {
		if (!element || !drawable) return;
		const readOnly = locked;
		const startedAt = resets;
		void begun;
		const el = element;
		const id = noteId;
		// Read again when the editor goes, by this key, never through the prop:
		// what holds it may be closing, its note gone already.
		const resetKey = docKey(id);
		let d: LiveDoc | undefined;
		let opened: OpenDoc | undefined;
		let hearOthers: (() => void) | undefined;
		let made: Editor | undefined;
		let checker: NoteSpelling | undefined;
		let destroyed = false;
		part(() =>
			Promise.all([
				import('@tiptap/core'),
				import('../../docs/extensions'),
				import('@tiptap/extensions'),
				import('../../docs/ownMarkdown'),
				import('../../docs/liveText'),
				import('@tiptap/extension-collaboration-caret'),
				import('../../sync/docs'),
				readOnly ? null : import('./DocTools.svelte'),
				import('../../docs/linkview'),
				import('../../docs/commentMarks'),
				import('../../docs/nodeviews.svelte'),
				import('../../docs/formatting'),
				import('../../docs/diagrams'),
				import('../../docs/imageInput'),
				import('../../docs/linkTitle'),
				import('../../docs/pasting'),
				import('../../docs/undo'),
				import('../../docs/markdownCopy'),
				import('../../docs/readCursor'),
				import('../../docs/found'),
				import('../../docs/cursorPlace'),
				import('../../docs/headingFolds'),
				import('../../docs/math'),
				import('../../docs/shownNotes.svelte'),
				import('../../docs/audioLines'),
				import('../../noteDevice.svelte'),
				import('../../sync/openDoc'),
				import('@tiptap/pm/state'),
				note && !readOnly ? import('./DocToolbar.svelte') : null,
				readOnly ? null : import('./spelling')
			])
		).then(
			([
				{ Editor, Extension },
				{ docExtensions },
				{ Placeholder },
				{ editorMarkdown },
				{ LiveText },
				{ default: CollaborationCaret },
				{ LiveDoc },
				toolsModule,
				{ LinkView },
				{ CommentMarks, pinSelection, revealMark },
				{ foldView, FoldReveal, imageView, codeBlockView, drawingEmbedView },
				{ FONT_STACKS, NOTE_SCALE },
				{ DiagramEditing },
				{ ImageInput, takingMarkdown },
				{ LinkTitle },
				{ Pasting },
				{ noteUndo, writingBy },
				{ MarkdownCopy, placeIn, takeIn },
				{ FreshCursor },
				{ FoundMarks },
				{ CursorPlace },
				{ HeadingFolds },
				{ InlineMath },
				{ ShownNotes },
				{ AudioLines },
				{ foldsOf, keepFolds },
				{ openDoc },
				{ TextSelection },
				toolbarModule,
				spellingModule
			]) => {
				if (destroyed) return;
				stacks = FONT_STACKS;
				noteScale = NOTE_SCALE;
				textSelection = TextSelection;
				const [has, start] = untrack(() => [rows, begin]);
				// One that is only read writes nothing, and so has a document to itself.
				if (!readOnly) opened = openDoc(ws, id, has, start);
				const own = opened ? null : new LiveDoc(ws, id, async () => {});
				own?.sync(has);
				if (start) own?.begin(start);
				d = doc = opened?.doc ?? own!;
				const p = opened;
				const undoManager = noteUndo(d.ydoc.getXmlFragment(FRAGMENT));
				const speller = spellingModule && new spellingModule.NoteSpelling(ws, id, undoManager);
				checker = speller ?? undefined;
				spelling = checker;
				p?.awareness.on(
					'change',
					(hearOthers = () => {
						// Only when it is others: this device's own cursor changes too as its editor
						// leaves the note, when nothing may be set.
						const now = p.presence.others();
						if (now.join() !== here.join()) here = now;
					})
				);
				made = editor = new Editor({
					element: el,
					editable: !readOnly,
					extensions: [
						// Yjs keeps the undo history, one person's typing at a time.
						...docExtensions({
							nodeViews: {
								fold: foldView,
								image: imageView,
								codeBlock: codeBlockView,
								drawingEmbed: drawingEmbedView(ws, id)
							}
						}),
						FoldReveal,
						FoundMarks,
						InlineMath,
						ShownNotes.configure({ ws, inside: [...untrack(() => inside), id] }),
						AudioLines,
						...(note && !framed
							? [
									HeadingFolds.configure({
										remembered: foldsOf(id),
										keep: (folded) => keepFolds(id, folded)
									})
								]
							: []),
						// A locked note takes none of these: nothing is typed, dropped or pasted.
						...(p
							? [
									CursorPlace,
									DiagramEditing,
									// Pasted and dropped images, and other sites', go to the note's files.
									ImageInput.configure({ ws, noteId: id, sounds: true }),
									LinkTitle,
									Pasting
								]
							: []),
						LinkView.configure({ noteFor, follow, rest: framed ? null : rest }),
						CommentMarks.configure({ pins: untrack(() => pins) ?? null }),
						editorMarkdown(),
						...(p ? [Placeholder.configure({ placeholder })] : []),
						...(speller ? [speller.extension()] : []),
						// After all that Escape closes in the text itself.
						...(untrack(() => onescape)
							? [
									Extension.create({
										name: 'escape',
										priority: 1,
										addKeyboardShortcuts: () => ({ Escape: () => (onescape?.(), true) })
									})
								]
							: []),
						LiveText.configure({
							document: d.ydoc,
							field: FRAGMENT,
							yUndoOptions: { undoManager }
						}),
						...(p
							? [
									FreshCursor.configure({ document: d.ydoc }),
									CollaborationCaret.configure({
										provider: { awareness: p.awareness },
										user: { id: session.user?.id ?? '' },
										render: caret,
										selectionRender: (user) => {
											const id = typeof user.id === 'string' ? user.id : '';
											return id && id === session.user?.id
												? {}
												: {
														class: 'peer-selection',
														style: `--peer: var(--palette-${colorOf(id)}-soft)`
													};
										}
									})
								]
							: [])
					],
					editorProps: {
						attributes: readOnly
							? { 'aria-label': label, 'aria-readonly': 'true', class: 'doc-body' }
							: {
									'aria-label': label,
									role: 'textbox',
									'aria-multiline': 'true',
									class: 'doc-body'
								},
						handleKeyDown: (_view, e) =>
							(tools?.keydown(e) || (made && speller?.keydown(made, e))) ?? false,
						handleDOMEvents: {
							contextmenu: (_view, e) => {
								if (!made || !speller?.contextmenu(made, e)) return false;
								e.preventDefault();
								e.stopPropagation();
								return true;
							}
						}
					},
					onTransaction: ({ editor: ed, transaction }) => {
						version++;
						if (transaction.docChanged && peek) peek = null;
						// Not from the Markdown view: its text is older than the note now.
						if (transaction.docChanged && !takingMarkdown.has(ed)) {
							stale = true;
							untrack(reread);
						}
						empty = ed.isEmpty;
						styleOf(ed);
					},
					onCreate: ({ editor: ed }) => styleOf(ed),
					onFocus: () => (focused = true),
					onBlur: () => (focused = false)
				});
				if (readOnly) cursor?.lock();
				else {
					const was = cursor ?? handedTo(resetKey);
					cursor = undefined;
					if (was?.key === resetKey && document.activeElement === document.body) was.putIn(made);
					else was?.done();
				}
				// None on a locked note, whatever an editor before it had.
				Tools = toolsModule ? (toolsModule.default as never) : undefined;
				Toolbar = toolbarModule ? (toolbarModule.default as never) : undefined;
				shownEditor = made;
				const ed = made;
				const y = d.ydoc;
				view = {
					copy: () => new MarkdownCopy(y, ed.schema),
					placeIn,
					takeIn,
					take: (write) => {
						takingMarkdown.add(ed);
						try {
							writingBy(undoManager, write);
						} finally {
							takingMarkdown.delete(ed);
						}
					}
				};
				const held = untrack(() => pins);
				if (held) {
					// A locked note takes no comments: none is begun on its words.
					if (untrack(() => commentable))
						held.begin = () => {
							const pin = pinSelection(ed.state);
							if (!pin) return false;
							held.whole = false;
							held.draft = pin;
							held.active = DRAFT;
							held.onshow();
							return true;
						};
					held.reveal = (id) => revealMark(ed.view, id);
				}
				untrack(() => onready?.());
			}
		);
		return () => {
			destroyed = true;
			peek = null;
			empty = false;
			const held = untrack(() => pins);
			if (held) {
				held.begin = null;
				held.reveal = null;
			}
			// What was typed in the Markdown view and not written into the note yet goes with the rest.
			if (editor === made) {
				untrack(apply);
				letGo();
				view = undefined;
				editor = undefined;
			}
			if (shownEditor === made) shownEditor = undefined;
			const refused = resetsNow(resetKey) !== startedAt;
			const goesOn = !readOnly && !!made && handOn(resetKey, made);
			if (!readOnly && !goesOn && (refused || !leaving) && made?.isFocused)
				holdCursor(resetKey, made);
			focused = false;
			made?.destroy();
			checker?.close();
			if (spelling === checker) spelling = undefined;
			if (hearOthers) opened?.awareness.off('change', hearOthers);
			here = [];
			if (doc === d) doc = undefined;
			// Taken back by the server: what is left unsent goes too.
			if (opened) opened.leave(refused);
			else void d?.close();
		};
	});

	// The highlights follow the threads, and which of them is picked.
	$effect(() => {
		void pins?.pins;
		void pins?.active;
		void pins?.draft;
		untrack(() => {
			const ed = shownEditor;
			if (pins && ed && !ed.isDestroyed) ed.view.dispatch(ed.state.tr.setMeta(REDRAW_PINS, true));
		});
	});

	$effect(() => {
		void notes;
		untrack(() => {
			const ed = shownEditor;
			if (ed && !ed.isDestroyed) ed.view.dispatch(ed.state.tr.setMeta('linkNotes', true));
		});
	});

	// The language and the words that count follow the note to another subnotebook, and
	// what is added on other devices.
	$effect(() => spelling?.follow());
	$effect(() => {
		const on = preferences.current.spellCheck;
		const ed = shownEditor;
		const checker = spelling;
		untrack(() => {
			if (ed && !ed.isDestroyed) checker?.turn(ed, on);
		});
	});

	// Rows from other devices, and the server's merges of them.
	$effect(() => {
		const r = rows;
		untrack(() => doc?.sync(r));
	});

	// A day that someone began elsewhere meanwhile, without the text shown here, or that has
	// another template now: it is drawn again with what it has, before anything is typed on
	// what it doesn't.
	let begun = $state(0);
	$effect(() => {
		const start = rows.length ? null : (begin ?? null);
		untrack(() => {
			if (doc?.isOnlyBegun && doc.begun !== start) begun++;
		});
	});

	// Text waiting for its document, shown as it is.
	$effect(() => {
		if (!element || drawable) return;
		const el = element;
		const md = markdown;
		let made: Editor | undefined;
		let destroyed = false;
		part(() =>
			Promise.all([
				import('@tiptap/core'),
				import('../../docs/extensions'),
				import('../../docs/ownMarkdown'),
				import('../../docs/linkview'),
				import('../../docs/nodeviews.svelte'),
				import('../../docs/formatting')
			])
		).then(
			([{ Editor }, { docExtensions }, { editorMarkdown }, { LinkView }, views, formatting]) => {
				if (destroyed) return;
				stacks = formatting.FONT_STACKS;
				noteScale = formatting.NOTE_SCALE;
				made = new Editor({
					element: el,
					onCreate: ({ editor: ed }) => styleOf(ed),
					extensions: [
						...docExtensions({
							undo: true,
							nodeViews: {
								fold: views.foldView,
								image: views.imageView,
								codeBlock: views.codeBlockView,
								drawingEmbed: views.drawingEmbedView(ws, noteId)
							}
						}),
						LinkView.configure({ noteFor, follow }),
						editorMarkdown()
					],
					content: md,
					contentType: 'markdown',
					editable: false,
					editorProps: {
						attributes: { 'aria-label': label, 'aria-readonly': 'true', class: 'doc-body' }
					}
				});
			}
		);
		return () => {
			destroyed = true;
			made?.destroy();
		};
	});

	// The Markdown view: the document as Markdown, from the editor as it
	// is; what is changed goes back into the document as it is typed and
	// when the view closes, and nothing does if nothing changed. It is written through
	// a copy of the document as old as the text (docs/markdownCopy.ts), so what
	// came in since from elsewhere stays, and the text is read again, with that in
	// it, as soon as nothing typed is waiting. While a picture is still on its way
	// into the note the view takes no typing: written in, it would move the place
	// the picture goes to.
	let text = $state('');
	/** The text as last read or written, and as the note writes the same thing. */
	let shown = '';
	/** The second is written out only when it is asked for: in a long note that takes a while. */
	let plain = () => '';
	/** Whether the document has changed from elsewhere since the text was read. */
	let stale = false;
	let composing = false;
	let area = $state<HTMLTextAreaElement>();
	const saving = new Steady(apply);
	/** How long someone has not typed for before a line of theirs is written as the note writes it. */
	const DONE = 2000;
	let typedAt = 0;
	let later: ReturnType<typeof setTimeout> | undefined;
	/** From when the text may be read through again. */
	let readable = 0;
	let copy: MarkdownCopy | undefined;
	/** What the view needs of the open editor, loaded with it. */
	let view:
		| {
				copy: () => MarkdownCopy;
				placeIn: (before: string, after: string, pos: number) => number;
				takeIn: (typed: string, was: string, now: string, lessOfIt?: boolean) => string;
				take: (write: () => void) => void;
		  }
		| undefined;
	const waiting = $derived(source && !locked && arriving(noteId) > 0);
	// Without the blank lines the editor's empty last paragraph leaves.
	const trimmed = (md: string) => md.replace(/\n+$/, '');

	function letGo() {
		clearTimeout(later);
		copy?.destroy();
		copy = undefined;
	}
	function read() {
		letGo();
		stale = false;
		const now = trimmed(editor?.getMarkdown() ?? markdown);
		text = shown = now;
		plain = () => now;
		copy = view?.copy();
	}
	function apply() {
		saving.stop();
		if (!copy || !editor?.markdown) return;
		if (text === shown) return reread();
		const json = editor.markdown.parse(text);
		view?.take(() => copy?.write(json));
		shown = text;
		const { markdown: asMarkdown } = editor;
		plain = () => trimmed(asMarkdown.serialize(json));
		reread();
	}
	const lineCount = (md: string) => md.split('\n').length;
	/** How the note would write a text. */
	const says = (md: string) =>
		editor?.markdown ? trimmed(editor.markdown.serialize(editor.markdown.parse(md))) : '';
	/** Reads the text again after a change from elsewhere, unless that would disturb what is being typed. */
	function reread() {
		if (!source || !stale || !copy || !editor || !view || text !== shown || composing) return;
		const typing = !!area && document.activeElement === area;
		const before = text;
		const now = trimmed(editor.getMarkdown());
		let taken = now;
		// Half of a list or a link is not yet what the note would write, and some things can be
		// written in two ways: what nobody else changed is left as it was typed.
		clearTimeout(later);
		if (typing && trimmed(before) !== plain()) {
			const begun = performance.now();
			// Reading a long note through takes a while: not at each key of someone else's. A line
			// put in or taken out can't wait: what is typed in one that has moved would be lost.
			if (begun < readable && lineCount(now) === lineCount(plain())) {
				later = setTimeout(reread, readable - begun);
				return;
			}
			const both = [false, true]
				.map((less) => view!.takeIn(trimmed(before), plain(), now, less))
				.find((put) => says(put) === now);
			readable = performance.now() + 10 * (performance.now() - begun);
			if (both === undefined && Date.now() - typedAt < DONE) {
				later = setTimeout(reread, DONE);
				return;
			}
			taken = both ?? now;
		}
		stale = false;
		copy.catchUp();
		plain = () => now;
		// Blank lines at the end are kept too.
		text = shown = typing ? taken + before.slice(trimmed(before).length) : now;
		if (!typing || !area || !view) return;
		// The cursor stays by its words.
		const { selectionStart, selectionEnd, selectionDirection, scrollTop } = area;
		area.value = text;
		area.setSelectionRange(
			view.placeIn(before, text, selectionStart),
			view.placeIn(before, text, selectionEnd),
			selectionDirection
		);
		area.scrollTop = scrollTop;
	}
	$effect(() => {
		void shownEditor;
		if (!source) return;
		untrack(read);
		return () => {
			untrack(apply);
			letGo();
		};
	});
</script>

{#if showHere && people.length}
	<p class="here">
		<span class="faces" aria-hidden="true">
			{#each people as p (p.id)}<Avatar name={p.name} src={p.avatar} size={20} />{/each}
		</span>
		{people.map((p) => p.name).join(' and ')}
		{people.length === 1 ? 'is' : 'are'} here
	</p>
{/if}
<div class="frame" bind:this={frame}>
	<div
		class="doc doc-text"
		class:paper={note}
		class:hidden={source}
		style:--doc-font={docFont}
		style:--doc-heading-font={docFont}
		style:--doc-size={docSize}
		bind:this={element}
	></div>
	{#if Tools && shownEditor && frame && !source}
		<Tools
			bind:this={tools}
			{ws}
			{noteId}
			editor={shownEditor}
			{version}
			{focused}
			{frame}
			oncomment={pins ? () => pins.comment() : undefined}
			ontoolbar={() => toolbarFocus?.() ?? false}
		/>
	{/if}
</div>
{#if peek}
	{#await part( () => import('./NotePeek.svelte'), () => (peek = null) ) then { default: NotePeek }}
		{#key peek}
			<NotePeek
				{ws}
				noteId={peek.id}
				by={peek.by}
				onstay={() => clearTimeout(peekGoes)}
				onclose={() => (peek = null)}
			/>
		{/key}
	{/await}
{/if}
{#if source}
	<textarea
		class="source"
		class:paper={note}
		aria-label={`${label} as Markdown`}
		spellcheck="false"
		bind:this={area}
		bind:value={text}
		readonly={locked || waiting || !shownEditor}
		disabled={!live && !locked}
		oninput={() => {
			typedAt = Date.now();
			saving.typed();
		}}
		oncompositionstart={() => (composing = true)}
		oncompositionend={() => {
			composing = false;
			saving.typed();
		}}
		onblur={() => {
			apply();
			reread();
		}}></textarea>
{/if}
{#if waiting}
	<p class="waiting" role="status">Waiting for a picture to go in the note.</p>
{/if}
{#if !live && !locked}
	<p class="waiting">This becomes editable once this device has synced.</p>
{/if}

<style>
	/* A document's own type: the theme's note font, or
	   the note's own. Its Markdown (headings, links, lists, code, quotes, tables)
	   is styles/doctext.css, which the theme preview shares. */
	.doc {
		container-type: inline-size;
	}
	.doc :global(.doc-body) {
		min-height: 80px;
		padding: calc(var(--space-2) - 1px) calc(var(--space-3) - 1px);
		border: var(--border-width) solid transparent;
		border-radius: var(--radius-md);
		line-height: 1.55;
		outline: none;
	}
	.doc :global(.doc-body:hover) {
		border-color: var(--border);
	}
	.doc :global(.doc-body:focus) {
		border-color: var(--accent);
	}
	.doc :global(.doc-body[aria-readonly='true']:hover) {
		border-color: transparent;
	}
	.here {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: 0 var(--space-3) var(--space-1);
		font-size: var(--text-xs);
		color: var(--text-secondary);
	}
	.faces {
		display: inline-flex;
	}
	.faces > :global(* + *) {
		margin-left: -5px;
	}
	/* Someone else's cursor and selection, in their color. */
	.doc :global(.peer-caret) {
		position: relative;
		margin: 0 -1px;
		border-left: 2px solid var(--peer);
		word-break: normal;
		pointer-events: none;
		user-select: none;
	}
	.doc :global(.peer-name::after) {
		content: attr(data-name);
	}
	.doc :global(.peer-name) {
		position: absolute;
		left: -2px;
		bottom: 100%;
		padding: 0 4px;
		border-radius: var(--radius-sm) var(--radius-sm) var(--radius-sm) 0;
		background: var(--peer);
		color: var(--surface-0);
		font-size: var(--text-xs);
		font-weight: 600;
		line-height: 1.4;
		white-space: nowrap;
		user-select: none;
	}
	.doc :global(.peer-selection) {
		background: var(--peer);
	}
	.doc :global(.comment-mark) {
		background: var(--comment-mark);
		border-bottom: 2px solid var(--comment-mark-edge);
		cursor: pointer;
	}
	.doc :global(.comment-mark.active) {
		background: var(--comment-mark-active);
	}
	.hidden {
		display: none;
	}
	.source {
		display: block;
		width: 100%;
		min-height: 240px;
		padding: calc(var(--space-2) - 1px) calc(var(--space-3) - 1px);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--radius-md);
		background: var(--surface-1);
		color: var(--text-primary);
		font-family: var(--font-mono);
		font-size: var(--text-sm);
		line-height: 1.6;
		resize: vertical;
		field-sizing: content;
	}
	.source:focus-visible {
		border-color: var(--accent);
		outline: none;
	}
	/* A note reads as a document: larger type and room around it. */
	.doc.paper :global(.doc-body) {
		min-height: 50vh;
		padding: var(--space-2) 0;
		border: none;
		font-size: calc(var(--type-note) * var(--ui-scale) * var(--doc-size, 1));
		line-height: var(--leading-note);
	}
	/* No box around a note while it is written in: the cursor says where the
	   typing goes. */
	.doc.paper :global(.doc-body:is(:focus, :focus-visible)) {
		outline: none;
		box-shadow: none;
	}
	.doc.paper :global(.doc-body > * + *) {
		margin-top: 0.8em;
	}
	.waiting {
		padding: 0 var(--space-3);
		font-size: var(--text-xs);
		color: var(--text-secondary);
	}
	.doc :global(.doc-body > * + *) {
		margin-top: 0.6em;
	}
	/* Folding the text under a heading: a button beside it, there while the pointer is on
	   the heading, where there is one, and always once it is folded. */
	.doc :global(.can-fold) {
		position: relative;
	}
	.doc :global(.heading-toggle) {
		position: absolute;
		top: 0;
		left: -30px;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 1.3em;
		min-height: 24px;
		padding: 0;
		border: none;
		border-radius: var(--radius-sm);
		background: none;
		color: var(--text-secondary);
		opacity: 0;
		cursor: pointer;
		user-select: none;
	}
	.doc :global(:is(.can-fold:hover, .is-folded) > .heading-toggle),
	.doc :global(.heading-toggle:focus-visible) {
		opacity: 1;
	}
	.doc :global(.heading-toggle:hover) {
		background: var(--surface-2);
		color: var(--text-primary);
	}
	.doc :global(.is-folded > .heading-toggle svg) {
		transform: rotate(-90deg);
	}
	.doc :global(.is-folded::after) {
		content: ' …';
		color: var(--text-secondary);
	}
	.doc :global(.folded-away) {
		display: none !important;
	}
	/* Where nothing hovers it is always there, at the end of the line. */
	@media (max-width: 720px), (hover: none) {
		.doc :global(.can-fold) {
			padding-right: var(--touch-target);
		}
		.doc :global(.heading-toggle) {
			top: calc((1.3em - var(--touch-target)) / 2);
			right: 0;
			left: auto;
			width: var(--touch-target);
			height: var(--touch-target);
			opacity: 1;
		}
	}
	/* A heading starts a new part, so it has more room above it than a paragraph. */
	.doc :global(.doc-body > :is(h1, h2, h3, h4, h5, h6):not(:first-child)) {
		margin-top: 1.1em;
	}
	.doc :global(p.is-editor-empty:first-child::before) {
		content: attr(data-placeholder);
		float: left;
		height: 0;
		color: var(--text-muted);
		pointer-events: none;
	}
	/* What a link to a note points at, when it is in the trash. */
	.doc :global(.link-note) {
		margin-left: 0.3em;
		padding: 0 0.4em;
		border-radius: var(--radius-sm);
		background: var(--surface-2);
		color: var(--text-secondary);
		font-size: 0.8em;
		white-space: nowrap;
		user-select: none;
	}
	/* The bar and the / menu are placed inside this. */
	.frame {
		position: relative;
	}
	/* Checklists: the box beside its text. */
	.doc :global(ul[data-type='taskList']) {
		padding-left: 0.2em;
		list-style: none;
	}
	.doc :global(ul[data-type='taskList'] > li) {
		display: flex;
		align-items: flex-start;
		gap: var(--space-2);
	}
	.doc :global(ul[data-type='taskList'] > li > label) {
		display: flex;
		flex: none;
	}
	.doc :global(ul[data-type='taskList'] > li) {
		padding: 2px 0;
	}
	.doc :global(ul[data-type='taskList'] > li > label input) {
		/* At least 24px, the smallest target WCAG allows here. */
		width: max(var(--tap-min), 24px);
		height: max(var(--tap-min), 24px);
		margin: 0;
	}
	.doc :global(ul[data-type='taskList'] > li > div) {
		flex: 1;
		min-width: 0;
	}
	.doc :global(ul[data-type='taskList'] > li[data-checked='true'] > div > p) {
		color: var(--text-secondary);
		text-decoration: line-through;
	}
	/* Tables are styles/doctext.css's; a selected cell is the editor's. */
	.doc :global(.selectedCell) {
		background: var(--accent-soft);
	}
	/* Images: inline at the left, never wider than the text; given a size, a share
	   of its width on a line of its own, still at the left; given a side, with text
	   beside it, or in the middle where there's no room. */
	.doc :global(img) {
		max-width: 100%;
		height: auto;
		border-radius: var(--radius-md);
		vertical-align: bottom;
	}
	.doc :global(img.ProseMirror-selectednode),
	.doc :global(.doc-image.ProseMirror-selectednode img) {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
	}
	.doc :global(.doc-image) {
		display: inline-block;
		max-width: 100%;
		vertical-align: bottom;
	}
	.doc :global(.doc-image[data-size]) {
		display: block;
	}
	/* Its width is its own, a share of the column, set where it's drawn (docs/imageView.ts). */
	.doc :global(.doc-image[data-size] img) {
		width: 100%;
	}
	.doc :global(.doc-image[data-side='center']) {
		display: block;
		width: fit-content;
		margin-inline: auto;
	}
	.doc :global(.doc-image[data-side='left']) {
		float: left;
		margin: 0.2em var(--space-4) var(--space-2) 0;
	}
	.doc :global(.doc-image[data-side='right']) {
		float: right;
		margin: 0.2em 0 var(--space-2) var(--space-4);
	}
	/* As wide as the image, however long: it adds nothing to the width of one as it is. */
	.doc :global(.doc-image-caption) {
		display: block;
		contain: inline-size;
		margin-top: var(--space-1);
		font-size: 0.85em;
		color: var(--text-secondary);
	}
	.doc :global(.doc-body::after) {
		content: '';
		display: block;
		clear: both;
	}
	/* Highlights: fixed colors, the same in every theme, with the same dark text
	   on each, so they read in a dark scheme too. A link or code in one takes
	   that text color too, the link still underlined. */
	.doc :global(mark.highlight) {
		padding: 0 0.1em;
		border-radius: var(--radius-sm);
		background: var(--highlight-yellow);
		color: var(--highlight-text);
	}
	.doc :global(mark.highlight a),
	.doc :global(mark.highlight code) {
		color: var(--highlight-text);
	}
	.doc :global(mark.highlight code) {
		background: transparent;
	}
	@media (forced-colors: active) {
		.doc :global(mark.highlight) {
			background: Mark;
			color: MarkText;
		}
	}
	/* Words in another size, measured from the text around them. */
	.doc :global(.text-style[data-size='small']) {
		font-size: 0.85em;
	}
	.doc :global(.text-style[data-size='large']) {
		font-size: 1.3em;
	}
	.doc :global(.text-style[data-size='huge']) {
		font-size: 1.7em;
		line-height: 1.25;
	}
	/* Columns: side by side where there's room, one under another where there isn't. */
	.doc :global(.columns) {
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
		gap: var(--space-4);
	}
	.doc :global(.columns[data-layout='2:1']) {
		grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
	}
	.doc :global(.columns[data-layout='1:2']) {
		grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
	}
	.doc :global(.columns[data-layout='1:1:1']) {
		grid-template-columns: repeat(3, minmax(0, 1fr));
	}
	.doc :global(.column) {
		min-width: 0;
	}
	.doc :global(.column > * + *) {
		margin-top: 0.6em;
	}
	/* While it can be edited, a column shows where it is. */
	.doc :global(.doc-body[contenteditable='true'] .column) {
		padding: calc(var(--space-1) - 1px) calc(var(--space-2) - 1px);
		border: var(--border-width) dashed var(--border);
		border-radius: var(--radius-sm);
	}
	@container (max-width: 520px) {
		.doc :global(.columns),
		.doc :global(.columns[data-layout]) {
			grid-template-columns: minmax(0, 1fr);
		}
		/* Too narrow for text beside it: one on a side goes in the middle, at its own
		   size. One with no side stays where it is, at the left. */
		.doc :global(.doc-image:is([data-side='left'], [data-side='right'])) {
			display: block;
			float: none;
			width: fit-content;
			margin: 0 auto;
		}
	}
	/* Foldable sections: a button, the title, and what's under it while open. */
	.doc :global(.fold) {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr);
		align-items: start;
		gap: 0 var(--space-1);
	}
	.doc :global(.fold-toggle) {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: max(var(--tap-min), 1.6em);
		height: max(var(--tap-min), 1.6em);
		padding: 0;
		border: none;
		border-radius: var(--radius-sm);
		background: none;
		color: var(--text-secondary);
		cursor: pointer;
	}
	.doc :global(.fold-toggle:hover) {
		background: var(--surface-2);
	}
	.doc :global(.fold-toggle svg) {
		transition: transform var(--dur-micro) var(--ease);
	}
	.doc :global(.fold.open > .fold-toggle svg) {
		transform: rotate(90deg);
	}
	.doc :global(.fold-title) {
		font-weight: 600;
		min-height: 1.6em;
	}
	.doc :global(.fold-content > * + *) {
		margin-top: 0.5em;
	}
	.doc :global(.fold:not(.open) > .fold-content > :not(.fold-title)) {
		display: none;
	}
	/* A diagram: its drawing, and its source while the caret is in it, under
	   the drawing, or beside it where the block is wide enough. */
	.doc :global(.diagram-block) {
		container-type: inline-size;
		margin: 0.2em 0;
	}
	.doc :global(.diagram-inner) {
		display: grid;
		gap: var(--space-2);
	}
	.doc :global(.diagram-source) {
		display: none;
		margin: 0;
	}
	.doc :global(.diagram-block.editing .diagram-source) {
		display: block;
	}
	@container (min-width: 720px) {
		.doc :global(.diagram-block.editing .diagram-inner) {
			grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
			align-items: start;
		}
		.doc :global(.diagram-block.editing .diagram-source) {
			grid-row: 1;
			grid-column: 1;
		}
	}
	.doc :global(.drawing-embed) {
		margin: 0.2em 0;
	}
	.doc :global(.drawing-embed.ProseMirror-selectednode) {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		border-radius: var(--radius-md);
	}
	.doc :global(.diagram-block.ProseMirror-selectednode) {
		outline: var(--focus-ring-width) solid var(--focus-ring-color);
		border-radius: var(--radius-md);
	}
	/* The link that a note shown here stands in place of (docs/shownNotes.svelte.ts). */
	.doc :global(.shown-note-link) {
		display: none;
	}
	/* Math in a line (docs/math.ts): drawn, and as it is written while the cursor is in its
	   paragraph. */
	.doc :global(.math) {
		display: inline-block;
		cursor: default;
	}
	.doc :global(.math.wrong) {
		color: var(--danger);
		font-family: var(--font-mono);
		font-size: 0.9em;
	}
	.doc :global(:is(.math-hidden, code:has(> .math-hidden))) {
		display: none;
	}
	/* Boxes: GitHub's note, tip, important, warning and caution. */
	.doc :global(aside.callout) {
		--box: var(--palette-blue);
		--box-soft: var(--palette-blue-soft);
		padding: var(--space-2) var(--space-3);
		border-left: 3px solid var(--box);
		border-radius: var(--radius-sm);
		background: var(--box-soft);
	}
	.doc :global(aside.callout::before) {
		content: attr(aria-label);
		display: block;
		margin-bottom: var(--space-1);
		font-size: var(--text-sm);
		font-weight: 600;
	}
	.doc :global(aside.callout[data-kind='tip']) {
		--box: var(--palette-green);
		--box-soft: var(--palette-green-soft);
	}
	.doc :global(aside.callout[data-kind='important']) {
		--box: var(--palette-purple);
		--box-soft: var(--palette-purple-soft);
	}
	.doc :global(aside.callout[data-kind='warning']) {
		--box: var(--palette-amber);
		--box-soft: var(--palette-amber-soft);
	}
	.doc :global(aside.callout[data-kind='caution']) {
		--box: var(--palette-red);
		--box-soft: var(--palette-red-soft);
	}
	.doc :global(aside.callout > * + *) {
		margin-top: 0.5em;
	}
	/* Code: highlighted with the text's own colors, so it reads in every theme. */
	.doc :global(.hljs-keyword),
	.doc :global(.hljs-built_in),
	.doc :global(.hljs-literal),
	.doc :global(.hljs-number) {
		color: var(--accent-text);
	}
	.doc :global(.hljs-title),
	.doc :global(.hljs-section),
	.doc :global(.hljs-type) {
		font-weight: 600;
	}
	.doc :global(.hljs-string),
	.doc :global(.hljs-regexp) {
		color: var(--text-secondary);
	}
	.doc :global(.hljs-comment),
	.doc :global(.hljs-quote) {
		color: var(--text-secondary);
		font-style: italic;
	}
	@media (max-width: 720px) {
		/* A note reads at a phone's size. */
		.doc.paper :global(.doc-body) {
			min-height: 40vh;
			font-size: calc(max(var(--text-lg), var(--type-note) * var(--ui-scale)) * var(--doc-size, 1));
		}
		/* A table keeps its words on their lines and scrolls sideways in its box,
		   edge to edge on a note; a long cell still wraps, at a readable width. */
		.doc :global(.tableWrapper) {
			overscroll-behavior-x: contain;
		}
		.doc.paper :global(.tableWrapper) {
			margin-inline: calc(-1 * var(--space-4));
			padding-inline: var(--space-4);
		}
		.doc :global(:is(th, td) > p) {
			width: max-content;
			min-width: 100%;
			max-width: 15em;
		}
		/* Code keeps its lines and scrolls sideways. */
		.doc :global(pre) {
			white-space: pre;
			overscroll-behavior-x: contain;
		}
		/* A checklist's box at the text's size, in a finger's target the row's height. */
		.doc :global(ul[data-type='taskList'] > li) {
			gap: 0;
			padding: 0;
		}
		.doc :global(ul[data-type='taskList'] > li > label) {
			align-items: center;
			justify-content: center;
			width: var(--touch-target);
			height: var(--touch-target);
			margin-left: calc((22px - var(--touch-target)) / 2);
		}
		.doc :global(ul[data-type='taskList'] > li > label input) {
			width: 22px;
			height: 22px;
		}
		.doc :global(ul[data-type='taskList'] > li > div) {
			padding-top: calc((var(--touch-target) - 1lh) / 2);
		}
	}
</style>
