<script lang="ts">
	// The Quick note: a title nobody has to give, the text with the cursor in it, and
	// where it goes. The text is the note's own editor. Until that has loaded a plain
	// field stands in for it, so that the first key counts, and what was typed there is
	// in the note when the editor takes its place, with the cursor where it was.
	import Check from '@lucide/svelte/icons/check';
	import Mic from '@lucide/svelte/icons/mic';
	import { flushSync, onDestroy, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { announce } from '../../announce.svelte';
	import { contextMenu } from '../../contextMenu.svelte';
	import { arriving } from '../../docs/arriving.svelte';
	import { isLocked, LOCKED_MESSAGE } from '../../noteLock';
	import { placeHref, placeName } from '../../notes';
	import { mayEdit } from '../../subnotebookRole';
	import { engine } from '../../sync/engine.svelte';
	import { moveNotes } from '../../sync/notes';
	import { toasts } from '../../toasts.svelte';
	import { ui } from '../../ui.svelte';
	import Announcer from '../Announcer.svelte';
	import Button from '../Button.svelte';
	import type DocEditor from '../doc/DocEditor.svelte';
	import { freshNote, type TextPlace } from './fresh.svelte';
	import { leavesOthers } from './leaving';
	import type { QuickSession } from './quickSession.svelte';
	import { part } from '../../part';

	interface Props {
		session: QuickSession;
		/** Whether it is the one to show; else it waits for a picture on its way, unseen. */
		open: boolean;
		/** It is closed, and nothing is on its way to it. */
		onover: () => void;
	}
	let { session, open, onover }: Props = $props();
	const uid = $props.id();
	const PLACEHOLDER = 'Start writing, or type / for a list, table or image.';

	const { ws, id } = untrack(() => session);
	const note = $derived(session.note);
	const replica = $derived(engine.replica(ws));
	const locked = $derived(isLocked(note));
	const fixed = $derived(locked || (!!note && !mayEdit(ws, note.subnotebookId)));
	const place = $derived(session.place);

	let dialog = $state<HTMLDialogElement>();
	let titleInput = $state<HTMLInputElement>();
	let plain = $state<HTMLTextAreaElement>();
	let title = $state('');
	let editor = $state<ReturnType<typeof DocEditor>>();
	/** What is written in: the plain field, then the editor beside it as it takes over, then only that. */
	let field = $state<'plain' | 'both' | 'editor'>('plain');
	const taken = $derived(field === 'editor');
	let composing = false;
	const loading = part(() => import('../doc/DocEditor.svelte'));

	// Before the page draws, so that the next key is the note's.
	$effect(() => {
		if (!open || !dialog || dialog.open) return;
		const opener = document.activeElement;
		dialog.showModal();
		plain?.focus();
		return () => {
			// The browser gives the focus back, unless what had it is gone.
			queueMicrotask(() => {
				const now = document.activeElement;
				if ((!now || now === document.body) && opener instanceof HTMLElement && opener.isConnected)
					opener.focus();
			});
		};
	});

	// A new name from elsewhere shows, unless one is being typed here.
	$effect(() => {
		const stored = note?.title;
		if (stored !== undefined && document.activeElement !== untrack(() => titleInput))
			title = stored;
	});

	/** Where the cursor is in the plain field, by paragraph and letter. */
	function plainPlaces(el: HTMLTextAreaElement): TextPlace[] {
		const at = (pos: number) => {
			const before = el.value.slice(0, pos).split('\n');
			return { line: before.length - 1, letter: before.at(-1)!.length };
		};
		const ends = [at(el.selectionStart), at(el.selectionEnd)];
		return el.selectionDirection === 'backward' ? ends.reverse() : ends;
	}

	/** The editor has drawn: it goes on from the plain field, with no key between the two. */
	function takeOver() {
		if (field !== 'plain' || composing || !editor || !plain) return;
		session.typed(plain.value);
		session.save();
		editor.catchUp();
		editor.adopt(session.plain.client, session.left());
		const places = document.activeElement === plain ? plainPlaces(plain) : null;
		const top = plain.scrollTop;
		field = 'both';
		flushSync();
		if (places) editor.focusAt(places);
		const text = dialog?.querySelector('.doc-body');
		if (text) text.scrollTop = top;
		field = 'editor';
	}

	/** Saves all that is typed here, now. */
	function save() {
		if (!taken && plain) session.typed(plain.value);
		session.save();
		void editor?.flush();
		editor?.catchUp();
	}

	/** It is written in, or being opened in full, where it stays even with nothing in it; then it is over. */
	let life: 'going on' | 'to open in full' | 'over' = 'going on';
	/** Closed, and nothing on its way: a note with nothing in it goes. */
	function finish() {
		if (life === 'over' || open || arriving(id)) return;
		const stays = life === 'to open in full';
		life = 'over';
		save();
		if (!stays) session.letGoIfBlank(editor?.isBlank() ?? null);
		onover();
	}
	// However it is closed: by its buttons, by Escape, or by the palette opening.
	$effect(() => {
		if (open || !dialog) return;
		void arriving(id);
		untrack(() => {
			save();
			dialog?.close();
			finish();
		});
	});
	onDestroy(() => {
		if (life === 'over') return;
		// Signed out, or the like: as a page that goes.
		save();
		onover();
	});
	// A page that goes for good while it is open, with nothing in it, leaves nothing either.
	function leaving() {
		if (life === 'over' || arriving(id)) return;
		save();
		session.letGoIfBlank(editor?.isBlank() ?? null);
	}

	// Deleted on another device, or moved out of sight, while it is written in.
	$effect(() => {
		if (!open || !session.lost) return;
		untrack(() => {
			toasts.show('This note was deleted or moved away on another device');
			ui.close();
		});
	});

	async function full() {
		save();
		session.make();
		life = 'to open in full';
		const inTitle = document.activeElement === titleInput;
		const at = taken ? (editor?.cursorAt() ?? undefined) : plain && plainPlaces(plain);
		const nothing = !title.trim() && (editor?.isBlank() ?? !plain?.value.trim());
		freshNote.set({ id, named: !inTitle && !nothing, body: '', at });
		const to = placeHref(place, id);
		ui.close();
		flushSync();
		// The note takes the focus, not what had it before the dialog.
		(document.activeElement as HTMLElement | null)?.blur();
		// The note takes the focus itself: with a reset, going there from Unfiled
		// would take it away again.
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved in placeHref
		await goto(to, { reset: false });
	}

	// Another subnotebook: a note that is there already moves, as from the list.
	let asking = $state.raw<{ to: string | null } | null>(null);
	function choose(e: Event & { currentTarget: HTMLSelectElement }) {
		const to = e.currentTarget.value || null;
		if (to === place || session.choose(to)) return;
		if (note && leavesOthers(ws, [note], to)) {
			// Until that is answered it is where it was.
			e.currentTarget.value = place ?? '';
			asking = { to };
		} else void move(to);
	}
	async function move(to: string | null) {
		save();
		const { stayed } = await moveNotes(ws, [id], { subnotebookId: to });
		if (stayed.length) toasts.show(LOCKED_MESSAGE);
		else if (replica) announce(`Moved to ${placeName(replica, to)}`);
	}

	// On a phone the text leaves room for the keyboard.
	let seen = $state(0);
	$effect(() => {
		const vv = window.visualViewport;
		if (!vv) return;
		const look = () => (seen = vv.height);
		look();
		vv.addEventListener('resize', look);
		return () => vv.removeEventListener('resize', look);
	});
</script>

<svelte:window onpagehide={leaving} />

<dialog
	bind:this={dialog}
	aria-labelledby="{uid}-heading"
	style:--text-room={seen ? `${Math.max(150, seen - 386)}px` : null}
	oncancel={(e) => {
		// Canceling a file picker in it is not canceling the note.
		if (e.target !== e.currentTarget) return;
		e.preventDefault();
		ui.close();
	}}
	onclose={(e) => e.target === e.currentTarget && !e.currentTarget.open && open && ui.close()}
>
	<h2 id="{uid}-heading">Quick note</h2>
	<div class="field">
		<label for="{uid}-title">Title <span class="optional">optional</span></label>
		<input
			id="{uid}-title"
			maxlength="200"
			autocomplete="off"
			placeholder="The first line, if you leave this empty"
			readonly={fixed}
			bind:this={titleInput}
			bind:value={title}
			oninput={() => session.titled(title)}
			onblur={() => session.save()}
			onkeydown={(e) => {
				if (e.key !== 'Enter' || e.isComposing) return;
				e.preventDefault();
				(taken ? dialog?.querySelector<HTMLElement>('.doc-body') : plain)?.focus();
			}}
		/>
	</div>
	<div class="text" class:taken>
		{#if !taken}
			<textarea
				aria-label="Note"
				placeholder={PLACEHOLDER}
				value={untrack(() => session.plain.text)}
				bind:this={plain}
				oninput={(e) => session.typed(e.currentTarget.value)}
				oncompositionstart={() => (composing = true)}
				oncompositionend={() => {
					composing = false;
					// Once the browser has said what was typed.
					setTimeout(() => untrack(takeOver));
				}}></textarea>
		{/if}
		{#await loading then { default: Editor }}
			<div class="live" class:drawn={field !== 'plain'} inert={field === 'plain'}>
				<Editor
					{ws}
					noteId={id}
					markdown={note?.body ?? ''}
					label="Note"
					placeholder={PLACEHOLDER}
					showHere={false}
					locked={fixed}
					onready={takeOver}
					onescape={() => ui.close()}
					bind:this={editor}
				/>
			</div>
		{:catch}
			<p class="why" role="alert">
				The editor could not be loaded. What you type here is kept all the same.
			</p>
		{/await}
	</div>
	<div class="tags">
		{#await part(() => import('./QuickTags.svelte')) then { default: QuickTags }}
			<QuickTags {session} {title} {fixed} />
		{/await}
	</div>
	{#if locked}<p class="why">{LOCKED_MESSAGE}</p>{/if}
	<div class="field">
		<label for="{uid}-place">Subnotebook</label>
		<select id="{uid}-place" value={place ?? ''} disabled={fixed} onchange={choose}>
			{#each session.places as p (p)}
				<option value={p ?? ''}>{replica ? placeName(replica, p) : ''}</option>
			{/each}
		</select>
	</div>
	<div class="foot">
		<p class="saved"><Check size={14} />Saved as you type</p>
		<button
			type="button"
			class="record"
			aria-label="Record a voice note, up to 60 minutes"
			title="Record a voice note, up to 60 minutes"
			disabled={fixed || !taken}
			onclick={() => editor?.record()}><Mic size={16} /></button
		>
		<Button onclick={() => void full()}>Open in full</Button>
		<Button variant="primary" onclick={() => ui.close()}>Done</Button>
	</div>
	<Announcer inDialog />
	{#if open && contextMenu.open}
		<!-- The page's own is out of reach behind the dialog: a misspelled word's menu. -->
		{#await part( () => import('../ContextMenu.svelte'), () => contextMenu.close() ) then { default: ContextMenu }}
			<ContextMenu open={contextMenu.open} />
		{/await}
	{/if}
</dialog>
{#if asking && note}
	{@const { to } = asking}
	{#await part( () => import('./ToUnfiled.svelte'), () => (asking = null) ) then { default: ToUnfiled }}
		<ToUnfiled
			{ws}
			notes={[note]}
			onclose={() => (asking = null)}
			onconfirm={() => {
				void move(to);
				asking = null;
			}}
		/>
	{/await}
{/if}

<style>
	dialog {
		width: min(560px, calc(100vw - 32px));
		padding: calc(var(--space-5) - 1px);
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-lg);
		background: var(--dialog-bg);
		color: var(--text-primary);
		box-shadow: var(--shadow-lg);
		/* The editor's menus may reach past its edge. */
		overflow: visible;
	}
	/* Not a grid: WebKit, which the desktop app has on Linux, stretches that to the height of the window. */
	dialog[open] {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}
	dialog > :global(*) {
		flex-shrink: 0;
	}
	dialog::backdrop {
		/* With the value as written, for browsers whose ::backdrop does not inherit custom properties. */
		background: var(--scrim, oklch(0 0 0 / 0.25));
	}
	h2 {
		margin: 0;
		font-size: var(--text-lg);
	}
	.field {
		display: grid;
		gap: var(--space-1);
	}
	label {
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 600;
	}
	.optional {
		font-weight: 400;
	}
	input,
	select {
		width: 100%;
		min-width: 0;
		height: calc(34px * var(--control-scale));
		padding: 0 calc(var(--space-3) - 1px);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--input-radius);
		background: var(--input-bg);
		color: var(--input-text);
	}
	select {
		/* The browser puts a little more before the words. */
		padding: 0 var(--space-2);
	}
	input::placeholder {
		color: var(--input-placeholder);
	}
	/* The two are one box, in one place: the plain field, and then the editor. */
	.text {
		position: relative;
		min-width: 0;
	}
	textarea,
	.text :global(.doc .doc-body) {
		box-sizing: border-box;
		display: block;
		width: 100%;
		height: 150px;
		min-height: 150px;
		max-height: var(--text-room, 50vh);
		padding: calc(var(--space-3) - 1px);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--input-radius);
		background: var(--input-bg);
		color: var(--input-text);
		font-size: var(--text-sm);
		line-height: 1.55;
		overflow-y: auto;
		overflow-wrap: break-word;
	}
	textarea {
		resize: none;
		field-sizing: content;
	}
	.text :global(.doc .doc-body) {
		height: auto;
	}
	.live:not(.drawn) {
		position: absolute;
		inset: 0;
		visibility: hidden;
	}
	/* For the moment both are there, the editor is over the field. */
	.text:not(.taken) .live.drawn {
		position: absolute;
		inset: 0;
	}
	.tags {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-1) var(--space-2);
		/* Room for the ring around what has the focus, which scrolling would cut off. */
		margin: -5px;
		padding: 5px;
		/* As high as a line of them before they are there, so that nothing moves. */
		min-height: calc(max(var(--tap-min), 24px) + 10px);
		max-height: 25vh;
		overflow-y: auto;
	}
	.why {
		margin: 0;
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	.foot {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: var(--space-2);
	}
	.saved {
		display: flex;
		align-items: center;
		gap: 6px;
		margin: 0 auto 0 0;
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	.record {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex: none;
		width: calc(32px * var(--control-scale));
		height: calc(32px * var(--control-scale));
		border: none;
		border-radius: var(--radius-sm);
		background: none;
		color: var(--text-secondary);
		cursor: pointer;
	}
	.record:hover:not(:disabled) {
		background: var(--surface-2);
		color: var(--text-primary);
	}
	/* Too low for all of it, as a phone on its side is: it scrolls. */
	@media (max-height: 480px) {
		dialog {
			overflow: auto;
		}
	}
	@media (max-width: 720px) {
		dialog {
			width: auto;
			margin: calc(env(safe-area-inset-top) + var(--space-3)) var(--space-3) auto;
			padding: calc(var(--space-4) - 1px);
		}
		h2 {
			font-size: calc(18px * var(--ui-scale));
		}
		input,
		select {
			height: var(--touch-target);
			font-size: var(--text-lg);
		}
		label {
			font-size: var(--text-sm);
		}
		textarea,
		.text :global(.doc .doc-body) {
			font-size: var(--text-md);
		}
		.record {
			width: var(--touch-target);
			height: var(--touch-target);
		}
		.foot > :global(.button) {
			flex: 1 1 0;
			justify-content: center;
			height: var(--touch-target);
			font-size: var(--text-md);
		}
		.saved {
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			clip-path: inset(50%);
		}
	}
</style>
