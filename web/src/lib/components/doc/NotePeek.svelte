<script lang="ts">
	// The start of the note that a link leads to, by the link, while the pointer rests on it.
	import { onMount } from 'svelte';
	import { noteTitle, whereIs } from '../../notes';
	import { placeNear } from '../../popover';
	import { engine } from '../../sync/engine.svelte';
	import DocEditor from './DocEditor.svelte';

	interface Props {
		ws: string;
		noteId: string;
		/** The link. */
		by: HTMLElement;
		/** The pointer has come to it, so that it stays. */
		onstay: () => void;
		onclose: () => void;
	}
	let { ws, noteId, by, onstay, onclose }: Props = $props();

	const replica = $derived(engine.replica(ws));
	const note = $derived(replica?.note(noteId));
	let card = $state<HTMLElement>();
	let place = $state({ left: 0, top: 0 });

	function locate() {
		if (!card) return;
		place = placeNear(
			// A link that goes over two lines has two boxes.
			by.getClientRects()[0] ?? by.getBoundingClientRect(),
			{ width: card.offsetWidth, height: card.offsetHeight },
			{ width: innerWidth, height: innerHeight }
		);
	}
	onMount(() => {
		card?.showPopover();
		locate();
		const seen = new ResizeObserver(locate);
		seen.observe(card!);
		return () => seen.disconnect();
	});
</script>

<svelte:window
	onkeydowncapture={(e) => {
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
		}
		// Going on typing lets go of it too.
		onclose();
	}}
	onscrollcapture={(e) => !card?.contains(e.target as Node) && onclose()}
/>

{#if note}
	<div
		class="peek"
		popover="manual"
		role="group"
		aria-label={`The start of ${noteTitle(note)}`}
		bind:this={card}
		style:left={`${place.left}px`}
		style:top={`${place.top}px`}
		onpointerenter={onstay}
		onpointerleave={onclose}
	>
		<p class="name">{noteTitle(note)}</p>
		{#if replica}<p class="where">{whereIs(replica, note)}</p>{/if}
		<div class="text">
			<DocEditor
				{ws}
				{noteId}
				markdown={note.body}
				label={noteTitle(note)}
				placeholder=""
				showHere={false}
				locked
				commentable={false}
				framed
			/>
		</div>
	</div>
{/if}

<style>
	.peek {
		position: fixed;
		inset: auto;
		width: min(400px, calc(100vw - 16px));
		max-height: 300px;
		margin: 0;
		padding: var(--space-3) 0 0;
		overflow: hidden;
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-lg);
		background: var(--surface-0);
		color: var(--text-primary);
		box-shadow: var(--shadow-lg);
		font-size: var(--text-sm);
	}
	p {
		margin: 0;
		padding: 0 var(--space-3);
	}
	.name {
		overflow: hidden;
		font-weight: 600;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.where {
		color: var(--text-secondary);
		font-size: var(--text-xs);
	}
	/* The start of it, and no more: it fades out where it is cut. */
	.text {
		max-height: 240px;
		overflow: hidden;
		mask-image: linear-gradient(to bottom, var(--text-primary) 200px, transparent 240px);
	}
	.text :global(.doc-body) {
		min-height: 0;
	}
</style>
