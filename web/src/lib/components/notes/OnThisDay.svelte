<script lang="ts">
	// Under a day, folded: the daily notes of the same date in earlier years, and the notes
	// made on it. Nothing when there are none. All from this device, so offline too.
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import { dayOf } from '../../find/days';
	import { noteHref, noteTitle } from '../../notes';
	import { engine } from '../../sync/engine.svelte';
	import type { Note } from '../../sync/entities';

	interface Props {
		ws: string;
		day: string;
		/** The day's own note. */
		except: string;
	}
	let { ws, day, except }: Props = $props();

	/** Made before this, a note has lost when: nothing was made here earlier. */
	const SENSIBLE = '2000';
	const found = $derived.by(() => {
		const date = day.slice(4);
		const out: { note: Note; on: string }[] = [];
		for (const note of engine.replica(ws)?.liveNoteList() ?? []) {
			if (note.id === except) continue;
			const on = note.day ?? dayOf(new Date(note.createdAt));
			if (on.slice(4) === date && on < day && on >= SENSIBLE) out.push({ note, on });
		}
		return out.sort((a, b) =>
			a.on !== b.on ? (a.on < b.on ? 1 : -1) : Number(!!b.note.day) - Number(!!a.note.day)
		);
	});
</script>

{#if found.length}
	<details>
		<summary
			><ChevronRight size={14} />On this day<span class="count tabular">{found.length}</span
			></summary
		>
		<ul>
			{#each found as { note, on } (note.id)}
				<li>
					<span class="year tabular">{on.slice(0, 4)}</span>
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- noteHref resolves it -->
					<a href={noteHref(note)}>{noteTitle(note)}</a>
				</li>
			{/each}
		</ul>
	</details>
{/if}

<style>
	details {
		margin-top: var(--space-6);
		padding-top: var(--space-4);
		border-top: var(--border-width) solid var(--border);
	}
	summary {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-height: max(var(--tap-min), 28px);
		color: var(--text-secondary);
		font-size: var(--text-sm);
		font-weight: 600;
		cursor: pointer;
		list-style: none;
	}
	summary::-webkit-details-marker {
		display: none;
	}
	details[open] summary > :global(svg) {
		rotate: 90deg;
	}
	.count {
		font-weight: 400;
	}
	ul {
		margin: var(--space-2) 0 0;
		padding: 0;
		list-style: none;
	}
	li {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: max(var(--tap-min), 28px);
		font-size: var(--text-sm);
	}
	.year {
		color: var(--text-secondary);
	}
</style>
