<script lang="ts">
	import { onMount, tick, type Component } from 'svelte';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import { layout } from '../layout.svelte';
	import { part } from '../part';
	import { session } from '../session.svelte';

	let trigger = $state<HTMLElement>();
	const initial = $derived((session.notebook?.name ?? '?').slice(0, 1).toUpperCase());

	// It comes when the browser has a moment, or at once if it is pressed first, which then opens it.
	let Menu = $state.raw<Component<{ trigger: HTMLElement | undefined }>>();
	const load = () => import('./NotebookMenu.svelte').then((m) => (Menu = m.default));
	onMount(() => {
		const soon = () => void load().catch(() => {});
		if (typeof requestIdleCallback !== 'function') return void setTimeout(soon, 1000);
		const idle = requestIdleCallback(soon);
		return () => cancelIdleCallback(idle);
	});
	async function openOnceLoaded() {
		if (Menu) return;
		await part(load, () => {});
		await tick();
		trigger?.click();
	}
</script>

<button
	bind:this={trigger}
	class="trigger"
	type="button"
	popovertarget="notebook-menu"
	onclick={openOnceLoaded}
	aria-label="Switch notebook: {session.notebook?.name ?? ''}"
	title={layout.collapsed ? session.notebook?.name : undefined}
>
	<span class="avatar" aria-hidden="true">{initial}</span>
	<span class="name">{session.notebook?.name ?? 'Notebook'}</span>
	<ChevronDown size={14} />
</button>
{#if Menu}<Menu {trigger} />{/if}

<style>
	.trigger {
		display: flex;
		flex: 1;
		align-items: center;
		gap: var(--space-2);
		min-width: 0;
		padding: var(--space-1) var(--space-1) var(--space-1) var(--space-2);
		border: none;
		border-radius: var(--radius-md);
		background: none;
		font-weight: 600;
		cursor: pointer;
		anchor-name: --notebook-trigger;
	}
	.trigger:hover {
		background: var(--surface-3);
	}
	/* Close to its arrow, so a name of some length is whole at the sidebar's first width. */
	.name {
		margin-right: calc(-1 * var(--space-1));
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.avatar {
		display: grid;
		flex: none;
		place-items: center;
		width: 22px;
		height: 22px;
		border-radius: var(--radius-sm);
		background: var(--accent);
		color: var(--accent-contrast);
		font-size: var(--text-xs);
	}
</style>
