<script lang="ts">
	// The tags of a note, under its title, or of a template: each a link to the notes that
	// have it, and a button for more. In a quick note they are no links: one would leave it.
	import Plus from '@lucide/svelte/icons/plus';
	import { tagHref } from '../../notes';

	interface Props {
		tags: string[];
		plain?: boolean;
		/** Asks for a tag, beside the button; not given where they can't be changed. */
		onadd?: (by: Element) => void;
	}
	let { tags, plain = false, onadd }: Props = $props();
</script>

{#if tags.length}
	<ul aria-label="Tags">
		{#each tags as tag (tag)}
			<li>
				{#if plain}<span>#{tag}</span>{:else}
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- tagHref resolves it -->
					<a href={tagHref(tag)}>#{tag}</a>
				{/if}
			</li>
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
	span,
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
		span,
		button {
			font-size: var(--text-sm);
		}
		/* A tag that takes several lines stays clear of the round ends. */
		a,
		span {
			padding: var(--space-1) var(--space-3);
			border-radius: calc(max(var(--tap-min), 24px) / 2);
		}
	}
</style>
