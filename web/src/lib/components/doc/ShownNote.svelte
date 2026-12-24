<script lang="ts">
	// A note shown inside another (docs/shownNotes.svelte.ts), in a frame: as it is now, only to
	// be read, with a link to open it. Its text loads once it is near what can be seen.
	import Link from '@lucide/svelte/icons/link';
	import X from '@lucide/svelte/icons/x';
	import { goto } from '$app/navigation';
	import { noteHref, noteTitle } from '../../notes';
	import { part } from '../../part';
	import { engine } from '../../sync/engine.svelte';

	interface Props {
		ws: string;
		noteId: string;
		/** The notes it is in, from the outermost. */
		inside: string[];
		/** It is one of those itself. */
		isLoop: boolean;
		/** It is in too many others. */
		isDeep: boolean;
		editable: boolean;
		onlink: () => void;
		onremove: () => void;
	}
	let { ws, noteId, inside, isLoop, isDeep, editable, onlink, onremove }: Props = $props();

	const row = $derived(engine.replica(ws)?.get('note', noteId));
	const note = $derived(row?.values.deleted_at == null && engine.replica(ws)?.note(noteId));
	const title = $derived(note ? noteTitle(note) : 'A note');
	const why = $derived(
		!row
			? 'This note is not available here.'
			: !note
				? 'This note is in the trash.'
				: isLoop
					? 'A note can’t show itself, not through another note either.'
					: isDeep
						? 'Open the note to see it: these are too many notes in one another.'
						: ''
	);

	let frame = $state<HTMLElement>();
	let isNear = $state(false);
	$effect(() => {
		if (!frame || isNear) return;
		const seen = new IntersectionObserver(
			(all) => {
				if (all.some((e) => e.isIntersecting)) isNear = true;
			},
			{ rootMargin: '400px' }
		);
		seen.observe(frame);
		return () => seen.disconnect();
	});

	function open(e: MouseEvent) {
		if (e.button || e.metaKey || e.ctrlKey || e.shiftKey) return;
		e.preventDefault();
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- an address made by noteHref
		void goto(noteHref({ id: noteId }));
	}
</script>

<section class="shown" aria-label={`${title}, shown here`} bind:this={frame}>
	<header>
		{#if note}
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- an address made by noteHref -->
			<a href={noteHref(note)} title="Open the note" onclick={open}>{title}</a>
		{:else}
			<span>{title}</span>
		{/if}
		{#if editable}
			<button
				type="button"
				aria-label="Show only the link"
				title="Show only the link"
				onclick={onlink}><Link size={14} /></button
			>
			<button
				type="button"
				aria-label="Take the note out of here"
				title="Take the note out of here"
				onclick={onremove}><X size={14} /></button
			>
		{/if}
	</header>
	{#if why}
		<p>{why}</p>
	{:else if note && isNear}
		{#await part(() => import('./DocEditor.svelte')) then { default: DocEditor }}
			<div class="text">
				<DocEditor
					{ws}
					{noteId}
					{inside}
					markdown={note.body}
					label={title}
					placeholder=""
					showHere={false}
					locked
					commentable={false}
					framed
				/>
			</div>
		{/await}
	{/if}
</section>

<style>
	.shown {
		margin: 0.4em 0;
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-md);
		background: var(--surface-0);
	}
	header {
		display: flex;
		align-items: center;
		gap: var(--space-1);
		padding: var(--space-1) var(--space-2) var(--space-1) var(--space-3);
		border-bottom: var(--border-width) solid var(--border);
		font-family: var(--font-ui);
		font-size: var(--text-sm);
	}
	a,
	span {
		align-content: center;
		flex: 1;
		min-width: 0;
		overflow: hidden;
		color: var(--text-primary);
		font-weight: 600;
		text-decoration: none;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	a:hover {
		text-decoration: underline;
	}
	button {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: max(var(--tap-min), 26px);
		min-height: max(var(--tap-min), 26px);
		border: none;
		border-radius: var(--radius-sm);
		background: none;
		color: var(--text-secondary);
		cursor: pointer;
	}
	button:hover {
		background: var(--surface-2);
		color: var(--text-primary);
	}
	p {
		margin: 0;
		padding: var(--space-2) var(--space-3);
		color: var(--text-secondary);
		font-family: var(--font-ui);
		font-size: var(--text-sm);
	}
	.text {
		padding: 0 var(--space-3);
	}
	/* Stronger than what the note around it says of its own text. */
	.shown .text :global(.doc .doc-body) {
		min-height: 0;
	}
</style>
