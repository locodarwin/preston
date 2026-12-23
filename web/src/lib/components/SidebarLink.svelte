<script lang="ts">
	import type { Component } from 'svelte';
	import type { HTMLAnchorAttributes } from 'svelte/elements';

	// One of the sidebar's links (Unfiled, Archive, Trash): an icon, a
	// name and how many are in it, which the collapsed sidebar hides (the app layout) and shows as
	// a tooltip. The theme editor's preview draws it too.
	interface Props extends HTMLAnchorAttributes {
		href: string;
		label: string;
		icon: Component<{ size?: number }>;
		/** How many it leads to; nothing is shown for none. */
		count?: number;
		current?: boolean;
		collapsed?: boolean;
	}

	let {
		href,
		label,
		icon: Icon,
		count = 0,
		current = false,
		collapsed = false,
		...rest
	}: Props = $props();
</script>

<!-- eslint-disable svelte/no-navigation-without-resolve -- callers pass a resolved path -->
<a
	{...rest}
	class="sidebar-link"
	{href}
	title={collapsed ? label : undefined}
	aria-current={current ? 'page' : undefined}
>
	<Icon size={16} />
	<span class="name">{label}</span>
	{#if count && !collapsed}<span class="count tabular">{count.toLocaleString('en-US')}</span>{/if}
</a>

<!-- eslint-enable svelte/no-navigation-without-resolve -->

<style>
	.sidebar-link {
		position: relative;
		display: flex;
		align-items: center;
		gap: var(--space-3);
		height: calc(32px * var(--control-scale));
		padding: 0 var(--space-2);
		border-radius: var(--radius-md);
		color: var(--sidebar-text);
		white-space: nowrap;
		transition: background-color var(--dur-micro) var(--ease);
	}
	.sidebar-link:hover {
		background: var(--sidebar-item-hover);
		color: var(--sidebar-text-active);
	}
	.sidebar-link[aria-current='page'] {
		background: var(--sidebar-item-active);
		color: var(--sidebar-text-active);
		font-weight: 550;
	}
	.count {
		margin-left: auto;
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 400;
	}
</style>
