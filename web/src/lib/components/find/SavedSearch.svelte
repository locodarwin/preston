<script lang="ts">
	// A saved search: the notes it finds now, on this device, and from then on.
	import FileText from '@lucide/svelte/icons/file-text';
	import { goto } from '$app/navigation';
	import { atMatch } from '../../find/atMatch.svelte';
	import { asking } from '../../find/asking.svelte';
	import { Following } from '../../find/following.svelte';
	import type { Hit } from '../../find/finder';
	import { Growing } from '../../growing.svelte';
	import { removeSearch } from '../../menus';
	import { noteHref } from '../../notes';
	import { engine } from '../../sync/engine.svelte';
	import { ui } from '../../ui.svelte';
	import Button from '../Button.svelte';
	import EmptyState from '../EmptyState.svelte';
	import FoundNote from './FoundNote.svelte';
	import { saySearch } from './sayFilter';

	let { ws, id }: { ws: string; id: string } = $props();
	const replica = $derived(engine.replica(ws)!);
	const search = $derived(replica.searches().find((s) => s.id === id));
	const query = $derived(search?.query ?? '');
	const filters = $derived(search?.filters ?? []);
	const isThere = $derived(!!search);
	const found = new Following(() => (isThere ? { ws, words: query, filters } : null));
	const growing = new Growing(() => found.hits.length);

	function change() {
		asking.ws = ws;
		asking.words = query;
		asking.filters = filters;
		ui.search();
	}
	async function remove() {
		if (!search) return;
		await removeSearch(ws, search);
	}
	function open(e: MouseEvent, hit: Hit) {
		// A new tab or window is the browser's to open.
		if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
		e.preventDefault();
		const words = found.words;
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- noteHref resolves it
		void goto(noteHref(hit)).then(() => atMatch.set(hit.id, words));
	}
</script>

{#if search}
	<header class="page"><h1>{search.name}</h1></header>
	<div class="top">
		<p>{saySearch(search, ws)}</p>
		<div class="do">
			<Button size="sm" onclick={change}>Change…</Button>
			<Button size="sm" onclick={() => ui.saveSearch({ id })}>Rename…</Button>
			<Button size="sm" onclick={remove}>Remove</Button>
		</div>
	</div>
	{#if found.hits.length}
		<h2>
			{found.hits.length.toLocaleString('en-US')}
			{found.hits.length === 1 ? 'note' : 'notes'}
		</h2>
		<ul aria-label="Notes it finds">
			{#each found.hits.slice(0, growing.limit) as hit (hit.id)}
				<li>
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- noteHref resolves it -->
					<a href={noteHref(hit)} onclick={(e) => open(e, hit)}>
						<FileText size={16} />
						<FoundNote {replica} row={hit.row} words={found.words} changed={hit.changed} />
					</a>
				</li>
			{/each}
		</ul>
		<div use:growing.more></div>
	{:else if found.done}
		<EmptyState title="No notes found" hint="A note that fits shows here by itself." />
	{/if}
{:else}
	<EmptyState
		title="This saved search is gone"
		hint="It was removed, or it is another person's: everyone has their own."
	/>
{/if}

<style>
	h1 {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.top {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2) var(--space-4);
		padding: var(--space-3) var(--space-5);
	}
	p {
		min-width: 0;
		margin: 0;
		color: var(--text-secondary);
		font-size: var(--text-sm);
		overflow-wrap: anywhere;
	}
	.do {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}
	h2 {
		margin: 0;
		padding: var(--space-2) var(--space-5);
		border-bottom: var(--border-width) solid var(--row-divider);
		color: var(--text-secondary);
		font-size: var(--text-sm);
		font-weight: 600;
	}
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	a {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: max(var(--tap-min), var(--row-height));
		padding: var(--space-2) var(--space-5);
		border-bottom: var(--border-width) solid var(--row-divider);
		color: var(--text-secondary);
	}
	a:hover {
		background: var(--row-hover-bg);
	}
	a:focus-visible {
		outline-offset: -2px;
	}
	a > :global(svg) {
		flex: none;
		color: var(--text-secondary);
	}
	@media (max-width: 720px) {
		.top,
		h2,
		a {
			padding-right: var(--space-4);
			padding-left: var(--space-4);
		}
		.do > :global(.button) {
			height: var(--touch-target);
			font-size: var(--text-md);
		}
		a {
			display: grid;
			grid-template-columns: auto minmax(0, 1fr);
			align-items: start;
			gap: 2px var(--space-3);
		}
		a > :global(svg) {
			margin-top: 3px;
		}
	}
</style>
