<script lang="ts">
	// Under what search found by words: the notes close in meaning to them. The server and a
	// language model find those, so they are asked for by pressing, and from then on, while
	// search is open, once typing rests. What was found by words never waits for them.
	import FileText from '@lucide/svelte/icons/file-text';
	import Waypoints from '@lucide/svelte/icons/waypoints';
	import { untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { announce } from '../../announce.svelte';
	import { api, call, messageOf, type Schemas } from '../../api/client';
	import { about } from '../../ask/about.svelte';
	import { timeOf, type Hit } from '../../find/finder';
	import { noteHref } from '../../notes';
	import type { Replica } from '../../sync/replica.svelte';
	import { ui } from '../../ui.svelte';
	import FoundNote from '../find/FoundNote.svelte';

	interface Props {
		ws: string;
		replica: Replica;
		words: string;
		/** The one to look in, or null for the whole notebook. */
		subnotebook: string | null;
		/** What was found by words, which is not shown twice. Null until that is done. */
		without: Hit[] | null;
	}
	let { ws, replica, words, subnotebook, without }: Props = $props();
	const uid = $props.id();

	/** How long nobody types before it is asked. */
	const REST = 700;

	/** Whether it was asked for. */
	let on = $state(false);
	let found = $state.raw<Schemas['CloseNote'][] | null>(null);
	let error = $state('');

	$effect(() => {
		if (!on) return;
		const body = { words, notebookId: ws, subnotebookId: subnotebook ?? undefined };
		const stop = new AbortController();
		const first = untrack(() => found === null && !error);
		const timer = setTimeout(
			() => {
				call(api.POST('/asking/close', { body, signal: stop.signal })).then(
					({ items }) => {
						if (stop.signal.aborted) return;
						found = items;
						error = '';
						announce(shown.length ? `${shown.length} close in meaning` : 'None close in meaning');
					},
					(err) => {
						if (stop.signal.aborted) return;
						found = null;
						error = messageOf(err);
					}
				);
			},
			first ? 0 : REST
		);
		return () => {
			clearTimeout(timer);
			stop.abort();
		};
	});

	const shown = $derived(
		(found ?? []).flatMap((c) => {
			const row = replica.get('note', c.noteId);
			if (!row || row.values.deleted_at != null) return [];
			if (without?.some((h) => h.id === c.noteId)) return [];
			return [{ ...c, row }];
		})
	);

	function go(c: (typeof shown)[number]) {
		ui.close();
		const note = { id: c.noteId, notebook_id: ws };
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- noteHref resolves it
		void goto(noteHref(note) + (c.paragraph ? `#p=${c.paragraph}` : ''));
	}
</script>

{#if !on}
	<button
		class="more"
		type="button"
		title="Your words go to the language model at {about.now.to}"
		onclick={() => (on = true)}><Waypoints size={16} />Close in meaning</button
	>
{:else}
	<section aria-labelledby="{uid}-title">
		<h2 id="{uid}-title">Close in meaning</h2>
		{#if error}
			<p>{error}</p>
		{:else if !found}
			<p>Looking…</p>
		{:else if !shown.length}
			<p>{found.length ? 'None but the ones above.' : 'None.'}</p>
		{:else}
			<ul>
				{#each shown as c (c.noteId)}
					<li>
						<button type="button" onclick={() => go(c)}>
							<FileText size={16} />
							<FoundNote
								{replica}
								row={c.row}
								words={[]}
								says={c.words}
								changed={timeOf(replica.noteClock(c.row.id))}
							/>
						</button>
					</li>
				{/each}
			</ul>
		{/if}
	</section>
{/if}

<style>
	section {
		border-top: var(--border-width) solid var(--border);
	}
	h2,
	p {
		margin: 0;
		padding: var(--space-3) var(--space-5) 0;
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 600;
	}
	p {
		padding-block: var(--space-2) var(--space-3);
		font-size: var(--text-sm);
		font-weight: 400;
	}
	ul {
		margin: 0;
		padding: var(--space-2);
		list-style: none;
	}
	button {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		width: 100%;
		min-height: max(var(--tap-min), 36px);
		padding: var(--space-2) var(--space-3);
		border: none;
		border-radius: var(--radius-md);
		background: none;
		color: var(--text-secondary);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}
	button:hover {
		background: var(--surface-2);
		color: var(--text-primary);
	}
	button :global(svg) {
		flex: none;
	}
	.more {
		width: calc(100% - 2 * var(--space-2));
		margin: 0 var(--space-2) var(--space-2);
		color: var(--accent-text);
		font-size: var(--text-sm);
	}
	@media (max-width: 720px) {
		h2,
		p {
			padding-inline: var(--space-4);
		}
		ul {
			padding: 0;
		}
		li button {
			display: grid;
			grid-template-columns: auto minmax(0, 1fr);
			align-items: start;
			gap: 2px var(--space-4);
			min-height: 56px;
			padding: var(--space-2) var(--space-4);
			border-bottom: var(--border-width) solid var(--row-divider);
			border-radius: 0;
		}
		.more {
			min-height: var(--touch-target);
		}
	}
</style>
