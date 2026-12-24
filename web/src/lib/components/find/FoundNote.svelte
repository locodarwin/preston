<script lang="ts">
	// A note that search found: what it is called, the words around what was found, where
	// it is, when it was changed, and its tags.
	import { formatDate } from '../../dates';
	import { mark, type Part } from '../../find/excerpt';
	import { excerptOf } from '../../find/finder';
	import { noteTitle, placeName } from '../../notes';
	import type { Replica, Row } from '../../sync/replica.svelte';

	interface Props {
		replica: Replica;
		row: Row;
		/** What it was found by, folded. */
		words: string[];
		/** When it was last changed, in milliseconds. */
		changed: number;
		/** What of its text is shown instead. */
		says?: string;
	}
	let { replica, row, words, changed, says }: Props = $props();

	const note = $derived(
		row.values as { title: string; body: string; subnotebook_id: string | null; tags?: string[] }
	);
	const parts = $derived(
		says === undefined ? excerptOf(replica, row, words) : says ? [{ text: says, hit: false }] : []
	);
	// Where the text has none of it, the name shows why it was found.
	const name = $derived<Part[]>(
		parts.some((p) => p.hit)
			? [{ text: noteTitle(note), hit: false }]
			: mark(noteTitle(note), words)
	);
	const when = $derived.by(() => {
		const day = new Date(changed);
		return day.toDateString() === new Date().toDateString() ? 'today' : formatDate(day);
	});
</script>

{#snippet marked(all: Part[])}{#each all as p, i (i)}{#if p.hit}<mark>{p.text}</mark
			>{:else}{p.text}{/if}{/each}{/snippet}

<span class="note">
	<span class="title">{@render marked(name)}</span>
	{#if parts.length}<span class="words">{@render marked(parts)}</span>{/if}
</span>
<span class="about">
	<span class="where"
		><span class="place">{placeName(replica, note.subnotebook_id)}</span>, {when}</span
	>
	{#if note.tags?.length}
		<span class="tags">{note.tags.map((t) => `#${t}`).join(' ')}</span>
	{/if}
</span>

<style>
	.note {
		display: grid;
		flex: 1;
		gap: 2px;
		min-width: 0;
	}
	.title,
	.words {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.title {
		color: var(--text-primary);
		font-weight: 550;
	}
	.words {
		font-size: var(--text-sm);
	}
	mark {
		border-radius: 2px;
		background: var(--highlight-yellow);
		color: var(--highlight-text);
	}
	.about {
		display: grid;
		flex: none;
		justify-items: end;
		max-width: 35%;
		font-size: var(--text-xs);
	}
	.about > span {
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	/* A long name of a subnotebook leaves room for when. */
	.about .where {
		display: flex;
		white-space: pre;
	}
	.place {
		overflow: hidden;
		text-overflow: ellipsis;
	}
	/* Under it, to the right. */
	@media (max-width: 720px) {
		.about {
			grid-column: 2;
			grid-auto-flow: column;
			justify-content: end;
			gap: var(--space-2);
			max-width: 100%;
			font-size: var(--text-sm);
		}
	}
</style>
