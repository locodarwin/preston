<script lang="ts">
	// A project's book to write in: the manuscript over the sync engine, with
	// spelling, pictures, counts and focus mode. The page around it says which
	// section is open, and hears when the writing goes on into another.
	import '../../spelling/spelling.css';
	import Maximize from '@lucide/svelte/icons/maximize';
	import { Extension, type AnyExtension } from '@tiptap/core';
	import { onDestroy, untrack } from 'svelte';
	import { announce } from '../../announce.svelte';
	import { imageSource } from '../../attachmentUrl';
	import { sectionName, KIND_NAMES } from '../../book/names';
	import { wordsLabel } from '../../book/words';
	import { contextMenu, type MenuItem, type MenuSpec } from '../../contextMenu.svelte';
	import { keymap } from '../../keys/keymap.svelte';
	import type { Manuscript } from '../../manuscript/manuscript';
	import ManuscriptView from '../../manuscript/Manuscript.svelte';
	import type { Placed } from '../../manuscript/outline';
	import { PictureInput, pictureView } from '../../manuscript/pictures';
	import { isList, listsFor, setWord } from '../../manuscript/wordLists';
	import type { LostText } from '../../manuscript/source';
	import { loseWords } from '../../recovered/lose';
	import {
		goToMisspelling,
		ignoreHere,
		misspellingAt,
		replaceMisspelling,
		Spelling,
		spellingPlugin,
		suggestionsFor,
		type Misspelling
	} from '../../spelling';
	import { ProjectBook } from '../../sync/bookSource.svelte';
	import {
		keepPictures,
		readWaiting,
		sendPictures,
		versionOf,
		waitingUrl
	} from '../../sync/book/pictures';
	import { restoreSection } from '../../sync/data';
	import { engine } from '../../sync/engine.svelte';
	import { noteWords } from '../../sync/openBooks.svelte';
	import { toasts } from '../../toasts.svelte';
	import { typing, ui } from '../../ui.svelte';
	import { altOf } from '../../uploads';
	import Button from '../Button.svelte';

	interface Props {
		ws: string;
		projectId: string;
		/** The section open in the page's address, which may be in the trash. */
		section: string | null;
		phone?: boolean;
		/** A section that opens without taking the focus: it is being named in the contents. */
		unfocused?: string | null;
		/** A section on its way to being opened from the contents, where it was not in the trash. */
		opening?: string | null;
		/** The history shows beside the text, or something from it in place of the text. */
		history?: 'closed' | 'beside' | 'over';
		/** The book is open in the editor, or no longer. */
		onbook?: (book: Manuscript | null) => void;
		/** Writing went on into another section. */
		onsection: (id: string) => void;
	}
	let {
		ws,
		projectId,
		section,
		phone = false,
		unfocused = null,
		opening = null,
		history = 'closed',
		onbook,
		onsection
	}: Props = $props();

	const project = $derived(engine.replica(ws)?.anyProject(projectId));
	const language = $derived(project?.language || 'en-US');
	const inTrash = (id: string) => !!engine.replica(ws)?.section(id)?.deletedAt;

	/** What one opening of the book is made of; another language makes another. */
	interface Open {
		source: ProjectBook;
		spelling: Spelling;
		extensions: AnyExtension[];
		at: string | null;
	}
	let open = $state.raw<Open | null>(null);
	let book = $state.raw<Manuscript | null>(null);
	/** The section shown by itself, from the trash. */
	let trashed = $state<string | null>(
		untrack(() => (section && inTrash(section) ? section : null))
	);
	let focusMode = $state(false);
	let root = $state<HTMLElement>();

	$effect(() => {
		const only = trashed;
		const tag = language;
		let gone = false;
		let mine: Open | undefined;
		const start = () => {
			if (gone) return;
			const spelling = new Spelling();
			spelling.setLists(listsFor(projectId));
			void spelling.setLanguage(tag);
			const source = new ProjectBook(ws, projectId, {
				trashed: only ?? undefined,
				onfail: () =>
					toasts.error('Your last changes could not be saved on this device. Trying again.')
			});
			mine = { source, spelling, extensions: extensionsWith(spelling), at: only ?? section };
			open = mine;
		};
		// Pictures not uploaded yet are drawn from this device.
		void readWaiting(ws).then(start);
		return () => {
			gone = true;
			keepPlace();
			// The editor first: a word half composed still goes into its document.
			untrack(() => book)?.destroy();
			mine?.source.close();
			mine?.spelling.close();
			open = book = null;
			onbook?.(null);
		};
	});
	onDestroy(() => noteWords([]));

	function extensionsWith(service: Spelling): AnyExtension[] {
		return [
			Extension.create({
				name: 'spelling',
				addProseMirrorPlugins: () => [
					spellingPlugin({ service, announce, beforeReplace: () => book?.boundary() })
				]
			}),
			PictureInput.configure({ keep: takePictures, before: () => book?.boundary() })
		];
	}
	/** Calls back when a picture's file is on the server and the server can be reached. */
	function whenThere(src: string, there: () => void): () => void {
		const v = versionOf(src);
		if (!v) return () => {};
		return $effect.root(() => {
			$effect(() => {
				if (engine.state !== 'offline' && engine.replica(v.ws)?.get('file_version', v.id))
					untrack(there);
			});
		});
	}
	const nodeViews = { image: pictureView({ waiting: waitingUrl, whenThere }) };

	function opened(b: Manuscript) {
		book = b;
		b.on('here', (id) => {
			if (id && !going) say(id);
		});
		b.on('counts', recount);
		b.on('here', recount);
		b.on('outline', recount);
		b.on('complete', recount);
		b.on('lost', keepLost);
		recount();
		onbook?.(b);
		if (section) {
			const place = readPlace();
			const back = !trashed && place?.sectionId === section ? place.offset : 0;
			goTo(b, section, { focus: false, offset: back });
			writeAtOnce(b);
		}
		// After the first screen: what it needs is read again and compared.
		const { source } = open!;
		setTimeout(() => {
			void source.findLost();
			void sendPictures();
		}, 1500);
	}

	/**
	 * Puts the cursor in a section with nothing in it yet, so the first words of
	 * a new book are typed into it. One with words opens to be read, and a
	 * phone's keyboard would cover half of it.
	 */
	function writeAtOnce(b: Manuscript) {
		const here = b.here;
		if (phone || b.readOnly || section === unfocused || !here || b.locked(here) || b.hasText(here))
			return;
		if (document.activeElement === document.body) b.view.focus();
	}

	// Which section is open

	/** The section the page was last told of, or told us of. */
	let known: string | null = untrack(() => section);
	/**
	 * Sections the address may still name while it catches up with the cursor. One
	 * of them can be in the trash by then, as after the undo of a split, and that
	 * is no wish to see it there.
	 */
	let behind: string[] = [];
	/** Going where the page said: no news to it. */
	let going = false;

	function say(id: string) {
		if (id === known) return;
		// The address follows a moment later, and until then it names the one before.
		// Back where the address still is, there is nothing to wait for.
		if (id === section) behind = [];
		else behind.push(id, ...(section ? [section] : []));
		known = id;
		onsection(id);
	}
	function goTo(b: Manuscript, id: string, how: { focus?: boolean; offset?: number }) {
		going = true;
		b.goTo(id, how);
		going = false;
	}
	async function follow(id: string) {
		const b = book;
		// Not open yet: it opens there.
		if (!b) {
			if (open) open = { ...open, at: id };
			return;
		}
		// Not out of a name being typed in the contents, nor out of the contents
		// when the name was done before the text was there.
		const field = () => !!document.activeElement?.closest('input, textarea, select');
		const was = field();
		await b.bring(id);
		if (book !== b || known !== id) return;
		goTo(b, id, { focus: !phone && id !== unfocused && !was && !field() });
	}
	$effect(() => {
		const id = section;
		const gone = !!id && inTrash(id);
		untrack(() => {
			if (id === known) behind = [];
			if (!id || behind.includes(id)) return;
			// Asked for another: the address is not on its way to any of those now.
			behind = [];
			const changed = id !== known;
			known = id;
			if (gone) {
				// Trashed before the address got to it, as by an undo straight after it was
				// made, it was not opened to be seen there.
				if (trashed || (changed && id !== opening)) trashed = id;
				else goOn();
			} else if (trashed) trashed = null;
			else if (changed) void follow(id);
		});
	});
	/** The open section went to the trash: the page follows the cursor to one that is still here. */
	function goOn() {
		const rows = book?.rows() ?? [];
		const next = rows.find((r) => r.id === book?.here && !inTrash(r.id)) ?? rows[0];
		if (next) say(next.id);
	}

	// Where the writing was, to come back to
	const PLACE = untrack(() => `preston.place.${projectId}`);
	function readPlace(): { sectionId: string; offset: number } | null {
		try {
			const p = JSON.parse(localStorage.getItem(PLACE) ?? 'null');
			return typeof p?.sectionId === 'string' && Number.isInteger(p.offset) ? p : null;
		} catch {
			return null;
		}
	}
	function keepPlace() {
		const at = untrack(() => (trashed ? null : book?.place()));
		if (!at) return;
		try {
			localStorage.setItem(PLACE, JSON.stringify(at));
		} catch {
			// Storage blocked: it opens at the section's start.
		}
	}

	// Counts

	interface Counted {
		part: { name: string; words: number } | null;
		chapter: { name: string; words: number } | null;
		/** Null until the whole book has been read. */
		book: number | null;
	}
	let counted = $state.raw<Counted>({ part: null, chapter: null, book: null });
	let counting: ReturnType<typeof setTimeout> | undefined;
	function recount() {
		counting ??= setTimeout(() => {
			counting = undefined;
			const b = book;
			if (!b) return;
			const placed = b.placed();
			const at = (id: string | null) => placed.find((p) => p.row.id === id);
			const here = at(b.here);
			let up: Placed | undefined = here;
			while (up && up.row.kind === 'scene') up = at(up.parentId);
			counted = {
				part: here
					? { name: KIND_NAMES[here.row.kind], words: b.counts.of(here.row.id).words }
					: null,
				chapter: up
					? {
							name: sectionName(up.row, up.number ?? undefined, b.source.language),
							words: b.counts.of(up.row.id).words
						}
					: null,
				book: b.complete ? b.counts.book.words : null
			};
			if (!trashed) noteWords(b.counts.words());
		}, 250);
	}

	// Words of this person's that lost their place

	function keepLost({ author, sectionId, key, text, why }: LostText) {
		// Someone else's are kept by their own device.
		if (author === engine.user) loseWords({ ws, kind: 'section', id: sectionId, key, text, why });
	}

	// Pictures

	async function takePictures(files: File[]) {
		const kept = await keepPictures(
			ws,
			projectId,
			files.map((f) => ({ name: f.name, mime: f.type, bytes: f }))
		).catch((err) => {
			console.warn('Preston: a picture could not be kept on this device:', err);
			return files.map(() => ({ refused: 'The picture could not be saved on this device.' }));
		});
		const refused = kept.flatMap((k) => ('refused' in k ? k.refused : []));
		if (refused.length) toasts.error([...new Set(refused)].join(' '));
		return kept.flatMap((k, i) => ('src' in k ? { src: k.src, alt: altOf(files[i].name) } : []));
	}
	let left: ReturnType<typeof setTimeout> | undefined;
	/** Pasted with words from elsewhere: only this library's own pictures stay. */
	function keepImage(src: string): boolean {
		if (versionOf(src)?.ws === ws) return true;
		if (src && imageSource(src).kind !== 'none') {
			clearTimeout(left);
			left = setTimeout(
				() => toasts.show('Pictures from other places were left out. Paste each one by itself.'),
				50
			);
		}
		return false;
	}

	// Spelling

	function menuFor(b: Manuscript, wrong: Misspelling) {
		return async (): Promise<MenuSpec> => {
			const words = await suggestionsFor(b.view, wrong);
			const put = (word: string) => {
				if (b.closed || !replaceMisspelling(b.view, wrong, word)) return;
				b.boundary();
				b.view.focus();
			};
			const add = (which: 'mine' | 'book') => {
				if (!setWord(which, projectId, wrong.word, true))
					return toasts.error('The word could not be saved on this device.');
				open?.spelling.setLists(listsFor(projectId));
				toasts.show(`"${wrong.word}" added.`, {
					onundo: () => {
						setWord(which, projectId, wrong.word, false);
						open?.spelling.setLists(listsFor(projectId));
					}
				});
			};
			const items: MenuItem[] = [];
			if (!b.readOnly) {
				for (const w of words.slice(0, 6))
					items.push({ id: `word-${w}`, label: w, run: () => put(w) });
				if (!words.length)
					items.push({ id: 'none', label: 'No suggestions', unavailable: 'No suggestions' });
				items.push('separator');
			}
			items.push(
				{ id: 'ignore', label: 'Ignore here', run: () => !b.closed && ignoreHere(b.view, wrong) },
				{ id: 'add-book', label: "Add to this book's words", run: () => add('book') },
				{ id: 'add-mine', label: 'Add to my words', run: () => add('mine') }
			);
			return { name: wrong.word, kind: 'spelling', items };
		};
	}
	function rightClick(e: MouseEvent) {
		const b = book;
		// With Shift, or from a held finger, the browser's own menu: cut, copy and paste.
		if (!b || e.shiftKey || (e as PointerEvent).pointerType === 'touch') return;
		if (!(e.target instanceof Node) || !b.view.dom.contains(e.target)) return;
		const byKey = e.button !== 2;
		const pos = byKey
			? b.state.selection.head
			: b.view.posAtCoords({ left: e.clientX, top: e.clientY })?.pos;
		if (pos !== undefined)
			spellingMenu(b, pos, e, byKey ? undefined : { x: e.clientX, y: e.clientY });
	}
	/** Opens the menu of a misspelled word there, by the word when no point is given. */
	function spellingMenu(b: Manuscript, pos: number, e: Event, point?: { x: number; y: number }) {
		const wrong = misspellingAt(b.state, pos);
		if (!wrong) return;
		e.preventDefault();
		e.stopPropagation();
		const at = b.view.coordsAtPos(wrong.from);
		const by = point ?? { x: at.left, y: at.bottom };
		void contextMenu.show(menuFor(b, wrong), b.view.dom, by, false);
	}

	// Keys

	// The history is beside the page, which focus mode leaves alone on the screen.
	$effect(() => {
		if (history !== 'closed') focusMode = false;
	});

	const focusHint = $derived(keymap.label('write.focus'));
	function setFocus(on: boolean) {
		focusMode = on;
		book?.view.focus();
	}
	function keys(e: KeyboardEvent) {
		if (ui.overlay || !book || e.isComposing || history === 'over') return;
		const how = { field: typing(e), handled: e.defaultPrevented };
		if (keymap.match('anywhere', e, how) === 'write.focus') {
			e.preventDefault();
			setFocus(!focusMode);
			return;
		}
		if (!root?.contains(e.target as Node | null)) return;
		// Not every browser makes a right-click of these.
		const menuKey = e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey);
		if (menuKey && !e.ctrlKey && !e.altKey && !e.metaKey && book.view.hasFocus())
			return spellingMenu(book, book.state.selection.head, e);
		const id = keymap.match('elsewhere', e, how);
		if (id !== 'write.misspelling-next' && id !== 'write.misspelling-prev') return;
		e.preventDefault();
		void goToMisspelling(book.view, id === 'write.misspelling-next' ? 'next' : 'previous');
	}
	function click(e: MouseEvent) {
		if (!(e.ctrlKey || e.metaKey) || e.button) return;
		const link = (e.target as Element).closest?.('.doc-body a[href]');
		const href = link?.getAttribute('href') ?? '';
		if (!/^(https?:|mailto:)/i.test(href)) return;
		e.preventDefault();
		window.open(href, '_blank', 'noopener,noreferrer');
	}
	function listChanged(e: StorageEvent) {
		if (isList(e.key, projectId)) open?.spelling.setLists(listsFor(projectId));
	}
</script>

<svelte:window onkeydown={keys} onpagehide={keepPlace} onstorage={listChanged} />

{#snippet tools()}
	<button
		type="button"
		class="tool"
		aria-label="Focus mode"
		title={focusHint ? `Focus mode (${focusHint})` : 'Focus mode'}
		aria-pressed={focusMode}
		tabindex="-1"
		onmousedown={(e) => e.preventDefault()}
		onclick={() => setFocus(!focusMode)}><Maximize size={16} /></button
	>
{/snippet}

{#snippet footer()}
	{#if focusMode}
		<div class="foot">
			<span class="where">
				{[project?.name, counted.chapter?.name].filter(Boolean).join(', ')}
			</span>
			<span class="end">{counted.book === null ? '' : wordsLabel(counted.book)}</span>
		</div>
	{:else if !phone && !trashed}
		<div class="foot bar">
			{#if counted.part}<span>{counted.part.name} {wordsLabel(counted.part.words)}</span>{/if}
			{#if counted.chapter && counted.part?.name === KIND_NAMES.scene}
				<span>Chapter {counted.chapter.words.toLocaleString('en-US')}</span>
			{/if}
			{#if counted.book !== null}
				<span>Book {counted.book.toLocaleString('en-US')}</span>
			{/if}
			<button
				type="button"
				class="end"
				title={focusHint ? `Focus mode (${focusHint})` : 'Focus mode'}
				onclick={() => setFocus(true)}>Focus mode</button
			>
		</div>
	{/if}
{/snippet}

<!-- The links and misspelled words in the text; each can be had from the keyboard too. -->
<!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
<div class="book" bind:this={root} oncontextmenu={rightClick} onclick={click}>
	{#if trashed}
		<p class="notice" role="status">
			This section is in the trash.
			{#if project && !project.archivedAt}
				<Button size="sm" onclick={() => trashed && void restoreSection(ws, trashed)}
					>Restore</Button
				>
			{/if}
		</p>
	{/if}
	{#if open}
		<ManuscriptView
			source={open.source}
			extensions={open.extensions}
			at={open.at}
			label={project?.name ?? 'Manuscript'}
			userId={engine.user ?? undefined}
			{nodeViews}
			{keepImage}
			{phone}
			{focusMode}
			onfocusmode={setFocus}
			onopen={opened}
			{tools}
			{footer}
		/>
	{/if}
</div>

<style>
	.book {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-width: 0;
		min-height: 0;
	}
	.notice {
		display: flex;
		flex: none;
		align-items: center;
		gap: var(--space-3);
		margin: 0;
		padding: var(--space-2) var(--space-4);
		border-bottom: var(--border-width) solid var(--border);
		background: var(--surface-2);
		font-size: var(--text-sm);
	}
	.foot {
		display: flex;
		flex: none;
		gap: var(--space-4);
		padding: var(--space-3) var(--space-5);
		color: var(--text-secondary);
		font-size: var(--text-sm);
		font-variant-numeric: tabular-nums;
	}
	.bar {
		align-items: center;
		padding: var(--space-1) var(--space-4);
		border-top: var(--border-width) solid var(--border);
	}
	.where {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.end {
		flex: none;
		margin-left: auto;
	}
	button.end {
		min-height: var(--tap-min);
		padding: var(--space-1) var(--space-2);
		border: none;
		border-radius: var(--radius-sm);
		background: none;
		color: inherit;
		font: inherit;
		cursor: pointer;
	}
	button.end:hover {
		background: var(--button-ghost-hover);
	}
	.tool {
		display: inline-flex;
		flex: none;
		align-items: center;
		justify-content: center;
		min-width: max(var(--tap-min), 28px);
		min-height: max(var(--tap-min), 28px);
		border: none;
		border-radius: var(--radius-sm);
		background: none;
		color: var(--text-primary);
		cursor: pointer;
	}
	.tool:hover {
		background: var(--surface-2);
	}
</style>
