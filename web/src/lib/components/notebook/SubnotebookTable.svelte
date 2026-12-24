<script lang="ts">
	// Subnotebooks as a list, in the notebook's order, each with how many notes it
	// has. Alt+Up and Alt+Down move the focused one.
	import Notebook from '@lucide/svelte/icons/notebook';
	import { tick } from 'svelte';
	import { resolve } from '$app/paths';
	import { announce } from '../../announce.svelte';
	import { menu, subnotebookActions } from '../../contextMenu.svelte';
	import { subnotebookColor } from '../../subnotebookColor';
	import type { Subnotebook } from '../../sync/entities';
	import LockChip from '../LockChip.svelte';
	import NameIcon from '../NameIcon.svelte';

	interface Props {
		ws: string;
		subnotebooks: Subnotebook[];
		label: string;
		countIn: (subnotebookId: string) => number;
		/** Moves one by a place, for those who may. */
		onmove?: (id: string, by: -1 | 1) => Promise<unknown>;
	}

	let { ws, subnotebooks, label, countIn, onmove }: Props = $props();
	let list = $state<HTMLElement>();

	async function keys(e: KeyboardEvent, p: Subnotebook, at: number) {
		if (!onmove || !e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
		e.preventDefault();
		const by = e.key === 'ArrowUp' ? -1 : 1;
		const to = at + by;
		if (to < 0 || to >= subnotebooks.length) return;
		announce(`Moved ${p.name} to ${to + 1} of ${subnotebooks.length}`);
		await onmove(p.id, by);
		await tick();
		list?.querySelector<HTMLElement>(`[data-subnotebook="${CSS.escape(p.id)}"] a`)?.focus();
	}
	const count = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'note' : 'notes'}`;
</script>

<ul aria-label={label} bind:this={list}>
	{#each subnotebooks as p, at (p.id)}
		<li use:menu={subnotebookActions(ws, p.id)} data-subnotebook={p.id}>
			<a
				href={resolve('/(app)/subnotebooks/[id]', { id: p.id })}
				aria-keyshortcuts={onmove ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
				onkeydown={(e) => void keys(e, p, at)}
				><NameIcon
					icon={p.icon}
					usual={Notebook}
					size={18}
					color={`var(--palette-${subnotebookColor(p.color)})`}
				/><span class="name"
					>{p.name}{#if p.description}<span class="about">{p.description}</span>{/if}</span
				></a
			>
			{#if p.private}<LockChip label="Private" />{/if}
			<span class="count tabular">{count(countIn(p.id))}</span>
		</li>
	{/each}
</ul>

<style>
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		position: relative;
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: max(var(--tap-min), calc(48px * var(--control-scale)));
		padding: var(--space-2) var(--space-3);
		border-bottom: var(--border-width) solid var(--row-divider);
	}
	li:hover {
		background: var(--row-hover-bg);
	}
	a {
		display: flex;
		flex: 1;
		align-items: center;
		gap: var(--space-3);
		min-width: 0;
		font-weight: 600;
	}
	/* The whole row opens the subnotebook; the link is what has focus. */
	a::after {
		content: '';
		position: absolute;
		inset: 0;
	}
	a:focus-visible {
		outline: none;
		box-shadow: none;
	}
	a:focus-visible::after {
		box-shadow: inset 0 0 0 2px var(--accent);
	}
	a > :global(svg) {
		flex: none;
	}
	.name {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.about {
		display: block;
		overflow: hidden;
		color: var(--text-secondary);
		font-size: var(--text-sm);
		font-weight: 400;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.count {
		flex: none;
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
</style>
