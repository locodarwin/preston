<script lang="ts">
	// What stands over a subnotebook's notes and over Unfiled: the way back on a
	// phone, the name, the subnotebook's tabs and its menu.
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import { resolve } from '$app/paths';
	import type { Snippet } from 'svelte';
	import { menu, type MenuSource } from '../contextMenu.svelte';
	import LockChip from './LockChip.svelte';

	interface Props {
		title: string;
		phone: boolean;
		/** Said beside the title when nobody else sees this. */
		only?: string;
		menuOf?: MenuSource;
		tabs?: Snippet;
		tools?: Snippet;
		/** At the far end, on a wide screen. */
		end?: Snippet;
	}
	let { title, phone, only = '', menuOf, tabs, tools, end }: Props = $props();
</script>

<header class="page" class:wide={!phone} use:menu={menuOf ?? (() => null)}>
	{#if phone}
		<a class="icon" href={resolve('/(app)')} aria-label="Notebook" title="Notebook"
			><ArrowLeft size={18} /></a
		>
	{/if}
	<h1>{title}</h1>
	{#if only}<LockChip label={only} />{/if}
	{#if tabs && !phone}{@render tabs()}{/if}
	{#if tools}<div class="tools" class:apart={(!tabs && !end) || phone}>{@render tools()}</div>{/if}
	{#if end && !phone}<div class="end">{@render end()}</div>{/if}
</header>
{#if tabs && phone}{@render tabs()}{/if}

<style>
	.end {
		margin-left: auto;
	}
	.page {
		flex: none;
		padding: 0 var(--space-3) 0 var(--space-5);
		container-type: inline-size;
	}
	/* The name keeps its room: the chip goes before it does, then the tabs draw in. */
	h1 {
		flex: 0 1 auto;
		min-width: min(120px, 100%);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.icon,
	.tools :global(.more) {
		display: grid;
		flex: none;
		place-items: center;
		width: max(var(--tap-min), 32px);
		height: max(var(--tap-min), 32px);
		padding: 0;
		border: none;
		border-radius: var(--radius-md);
		background: none;
		color: var(--text-secondary);
		cursor: pointer;
	}
	.icon:hover,
	.tools :global(.more:hover) {
		background: var(--button-ghost-hover);
	}
	@container (max-width: 560px) {
		.wide > :global(.lockchip) {
			display: none;
		}
	}
	/* Equal room to each side of the tabs keeps them in the middle. */
	.page > :global(.tabs) {
		margin: 0 auto;
	}
	.tools {
		display: flex;
	}
	.apart {
		margin-left: auto;
	}
	@media (max-width: 720px) {
		.page {
			padding: 0 var(--space-3);
		}
	}
</style>
