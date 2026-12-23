<script lang="ts">
	// A note's picture, beside what it says of its subject.
	import { fileUrl } from '../../attachmentUrl';
	import { noteTitle } from '../../notes';
	import { engine } from '../../sync/engine.svelte';
	import type { Note } from '../../sync/entities';
	import { setPicture } from '../../sync/notes';
	import Button from '../Button.svelte';

	interface Props {
		ws: string;
		note: Note;
		locked: boolean;
		onchange: () => void;
	}
	let { ws, note, locked, onchange }: Props = $props();
	const file = $derived(
		engine
			.replica(ws)
			?.noteAttachments(note.id)
			.find((a) => a.id === note.pictureId)
	);
	const remove = () =>
		import('../../menus').then((m) =>
			m.tracked('Removed the picture', () => setPicture(ws, note.id, null))
		);
</script>

<figure>
	{#if file}<img src={fileUrl(ws, file.id)} alt={`Picture of ${noteTitle(note)}`} />{:else}<span
			class="none">The picture is not here yet.</span
		>{/if}
	{#if !locked}
		<figcaption>
			<Button size="sm" variant="ghost" aria-label="Change the picture" onclick={onchange}
				>Change</Button
			>
			<Button
				size="sm"
				variant="ghost"
				aria-label="Remove the picture"
				onclick={() => void remove()}>Remove</Button
			>
		</figcaption>
	{/if}
</figure>

<style>
	figure {
		display: grid;
		gap: var(--space-1);
		margin: 0;
	}
	img {
		display: block;
		max-width: 100%;
		max-height: 260px;
		border-radius: var(--radius-md);
	}
	.none {
		padding: var(--space-4);
		border-radius: var(--radius-md);
		background: var(--surface-2);
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	figcaption {
		display: flex;
	}
</style>
