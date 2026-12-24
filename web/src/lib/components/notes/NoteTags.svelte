<script lang="ts">
	// A note's tags under its title: each a link to the notes that have it, and a button
	// for more.
	import Plus from '@lucide/svelte/icons/plus';
	import { tagHref } from '../../notes';
	import type { Note } from '../../sync/entities';

	interface Props {
		note: Note;
		/** Asks for a tag, beside the button; not given where they can't be changed. */
		onadd?: (by: Element) => void;
	}
	let { note, onadd }: Props = $props();
</script>

{#if note.tags.length}
	<ul aria-label="Tags">
		{#each note.tags as tag (tag)}
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- tagHref resolves it -->
			<li><a href={tagHref(tag)}>#{tag}</a></li>
		{/each}
	</ul>
{/if}
{#if onadd}
	<button
		type="button"
		data-add-tag
		aria-label="Add a tag"
		title="Add a tag"
		aria-haspopup="dialog"
		onclick={(e) => onadd(e.currentTarget)}><Plus size={12} />Tag</button
	>
{/if}

<style>
	/* In the line with the note's template, each chip by itself. */
	ul {
		display: contents;
		list-style: none;
	}
	li {
		display: flex;
		min-width: 0;
		max-width: 100%;
	}
	a,
	button {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		min-width: 0;
		min-height: max(var(--tap-min), 24px);
		padding: 0 var(--space-2);
		border: none;
		border-radius: var(--radius-full);
		background: var(--surface-2);
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 550;
		overflow-wrap: anywhere;
	}
	button {
		background: none;
		cursor: pointer;
	}
	a:hover,
	button:hover {
		background: var(--surface-2);
		color: var(--text-primary);
	}
	@media (max-width: 720px) {
		a,
		button {
			font-size: var(--text-sm);
		}
	}
</style>
