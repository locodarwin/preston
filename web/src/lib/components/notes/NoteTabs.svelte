<script lang="ts">
	// The notes that are open, as tabs over the one that shows. Only for who has turned them on
	// in Settings, on this device. A note that is opened gets one, and past twelve the first goes.
	import X from '@lucide/svelte/icons/x';
	import { goto } from '$app/navigation';
	import { noteDevice } from '../../noteDevice.svelte';
	import { noteHref, noteTitle, whereIs } from '../../notes';
	import { engine } from '../../sync/engine.svelte';

	interface Props {
		ws: string;
		/** The note that shows. */
		current: string;
	}
	let { ws, current }: Props = $props();

	const replica = $derived(engine.replica(ws));
	const notes = $derived(
		noteDevice.tabs(ws).flatMap((id) => (replica?.isLive(id) && replica.note(id)) || [])
	);
	let list = $state<HTMLElement>();
	$effect(() => {
		void current;
		void notes;
		list?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
	});

	function close(id: string) {
		const at = notes.findIndex((n) => n.id === id);
		const next = notes[at + 1] ?? notes[at - 1];
		if (!next) return;
		noteDevice.closeTab(ws, id);
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- noteHref resolves it
		if (id === current) void goto(noteHref(next));
	}
	/** Goes to the tab after this one, or before it. */
	export function step(way: 1 | -1) {
		const at = notes.findIndex((n) => n.id === current);
		const next = notes[(at + way + notes.length) % notes.length];
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- noteHref resolves it
		if (next && next.id !== current) void goto(noteHref(next));
	}
	export const closeCurrent = () => close(current);
</script>

<nav class="tabs" aria-label="Open notes" bind:this={list}>
	<ul>
		{#each notes as n (n.id)}
			<li class:current={n.id === current}>
				<!-- eslint-disable svelte/no-navigation-without-resolve -- noteHref resolves it -->
				<a
					href={noteHref(n)}
					title={replica ? `${noteTitle(n)}, in ${whereIs(replica, n)}` : undefined}
					aria-current={n.id === current ? 'page' : undefined}
					onauxclick={(e) => {
						if (e.button !== 1 || notes.length < 2) return;
						e.preventDefault();
						close(n.id);
					}}>{noteTitle(n)}</a
				>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
				{#if notes.length > 1}
					<button
						type="button"
						aria-label={`Close the tab of ${noteTitle(n)}`}
						title="Close the tab"
						onclick={() => close(n.id)}><X size={13} /></button
					>
				{/if}
			</li>
		{/each}
	</ul>
</nav>

<style>
	.tabs {
		/* A line of its own over the rest of the bar, from edge to edge. */
		flex: 0 0 calc(100% + var(--space-3) + var(--space-5));
		order: -1;
		min-width: 0;
		margin: calc(-1 * var(--space-1)) calc(-1 * var(--space-3)) 0 calc(-1 * var(--space-5));
		overflow-x: auto;
		border-bottom: var(--border-width) solid var(--border);
		background: var(--surface-1);
		scrollbar-width: none;
	}
	ul {
		display: flex;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		display: flex;
		flex: 0 1 200px;
		align-items: center;
		min-width: 90px;
		border-right: var(--border-width) solid var(--border);
	}
	li.current {
		background: var(--surface-0);
		box-shadow: inset 0 -2px var(--accent);
	}
	a {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		padding: var(--space-1) var(--space-1) var(--space-1) var(--space-3);
		color: var(--text-secondary);
		font-size: var(--text-sm);
		line-height: 24px;
		text-decoration: none;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.current a {
		color: var(--text-primary);
	}
	button {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: max(var(--tap-min), 24px);
		height: max(var(--tap-min), 24px);
		margin-right: 2px;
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
</style>
