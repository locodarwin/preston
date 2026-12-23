<script lang="ts" generics="T extends { id: string; name: string }">
	// A list in the sidebar under a heading that folds it: the series, the
	// projects. Alt+Up and Alt+Down move the focused one.
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import Plus from '@lucide/svelte/icons/plus';
	import { tick, type Snippet } from 'svelte';
	import type { HTMLAnchorAttributes } from 'svelte/elements';
	import { announce } from '../announce.svelte';
	import { layout } from '../layout.svelte';
	import { collapse } from '../motion';

	interface Props {
		id: string;
		title: string;
		items: T[];
		/** One row: a link, given what makes it part of the list. */
		row: Snippet<[T, HTMLAnchorAttributes]>;
		onadd?: () => void;
		addLabel: string;
		onmove?: (id: string, by: -1 | 1) => Promise<unknown>;
	}

	let { id, title, items, row, onadd, addLabel, onmove }: Props = $props();
	const open = $derived(layout.sidebarListOpen(id));
	let list = $state<HTMLElement>();

	async function reorder(e: KeyboardEvent, item: T) {
		if (!onmove || !e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
		e.preventDefault();
		const by = e.key === 'ArrowUp' ? -1 : 1;
		const at = items.findIndex((x) => x.id === item.id);
		const to = at + by;
		if (at < 0 || to < 0 || to >= items.length) return;
		announce(`Moved ${item.name} to ${to + 1} of ${items.length}`);
		await onmove(item.id, by);
		await tick();
		list?.querySelector<HTMLElement>(`[data-nav="${CSS.escape(item.id)}"]`)?.focus();
	}

	const attributes = (item: T) => ({
		'data-nav': item.id,
		title: layout.collapsed ? item.name : undefined,
		'aria-keyshortcuts': onmove ? 'Alt+ArrowUp Alt+ArrowDown' : undefined,
		onkeydown: (e: KeyboardEvent) => void reorder(e, item)
	});
</script>

<section class="section" aria-labelledby="sidebar-{id}-title">
	<div class="heading">
		<h2 id="sidebar-{id}-title">
			<!-- A collapsed sidebar's lists always show, so there is nothing to fold. -->
			{#if layout.collapsed}
				{title}
			{:else}
				<button
					class="fold"
					type="button"
					aria-expanded={open}
					aria-controls={open ? `sidebar-${id}` : undefined}
					onclick={() => layout.setSidebarList(id, !open)}
				>
					{title}<ChevronRight size={12} class={open ? 'turned' : undefined} />
				</button>
			{/if}
		</h2>
		{#if onadd}
			<button class="icon" type="button" aria-label={addLabel} title={addLabel} onclick={onadd}>
				<Plus size={16} />
			</button>
		{/if}
	</div>
	{#if open}
		<ul id="sidebar-{id}" bind:this={list} transition:collapse>
			{#each items as item (item.id)}<li>{@render row(item, attributes(item))}</li>{/each}
		</ul>
		{#if !items.length}<p>None yet</p>{/if}
	{/if}
</section>

<style>
	.fold {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		min-height: max(var(--tap-min), 24px);
		padding: 0;
		border: none;
		background: none;
		color: inherit;
		font: inherit;
		cursor: pointer;
	}
	.fold:hover {
		color: var(--text-primary);
	}
	.fold :global(.turned) {
		transform: rotate(90deg);
	}
	.heading {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 0 var(--space-1) 0 var(--space-2);
	}
	h2 {
		color: var(--text-secondary);
		font-family: var(--font-ui);
		font-size: var(--text-xs);
		font-weight: 600;
	}
	.icon {
		display: grid;
		place-items: center;
		width: max(var(--tap-min), 24px);
		height: max(var(--tap-min), 24px);
		padding: 0;
		border: none;
		border-radius: var(--radius-sm);
		background: none;
		color: var(--sidebar-text);
		cursor: pointer;
	}
	.icon:hover {
		background: var(--sidebar-item-hover);
		color: var(--sidebar-text-active);
	}
	ul {
		display: grid;
		/* No wider than the sidebar, so a long name ends in an ellipsis. */
		grid-template-columns: minmax(0, 1fr);
		gap: 2px;
		margin: var(--space-1) 0 0;
		padding: 0;
		list-style: none;
	}
	li > :global(a) {
		position: relative;
		display: flex;
		align-items: center;
		gap: var(--space-3);
		height: calc(30px * var(--control-scale));
		padding: 0 var(--space-2);
		border-radius: var(--radius-md);
		color: var(--sidebar-text);
	}
	li > :global(a:hover) {
		background: var(--sidebar-item-hover);
		color: var(--sidebar-text-active);
	}
	li > :global(a[aria-current='page']) {
		background: var(--sidebar-item-active);
		color: var(--sidebar-text-active);
		font-weight: 550;
	}
	li > :global(a > svg) {
		flex: none;
	}
	li :global(.name) {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	li :global(.count) {
		margin-left: auto;
		color: var(--text-secondary);
		font-size: var(--text-xs);
	}
	p {
		padding: var(--space-1) var(--space-2);
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
</style>
