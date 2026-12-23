<script lang="ts">
	// The tabs of a project or a series: its writing or its books, its bible
	// and its notes. Each is a link, to the address it is at.
	import { page } from '$app/state';
	import type { SpaceKind } from '../../sync/entities';

	interface Props {
		/** What the tabs are of, for screen readers. */
		label: string;
		/** The first tab: "Write", or "Books". */
		first: string;
		/** The tab shown, or null for the first. */
		current: SpaceKind | null;
	}
	let { label, first, current }: Props = $props();

	/** What only one tab has in its address. The section written in stays, to go back to. */
	const OWN = ['tab', 'page', 'template', 'thread', 'folder', 'file'];
	function hrefOf(tab: SpaceKind | null): string {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- made afresh each time
		const query = new URLSearchParams(page.url.search);
		for (const key of OWN) query.delete(key);
		if (tab) query.set('tab', tab);
		const search = query.toString();
		return page.url.pathname + (search ? `?${search}` : '');
	}
	const tabs = $derived([
		{ tab: null, name: first },
		{ tab: 'bible' as const, name: 'Compendium' },
		{ tab: 'notes' as const, name: 'Notes' }
	]);
</script>

<nav class="tabs" aria-label={label}>
	{#each tabs as t (t.name)}
		<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- same page, new query -->
		<a href={hrefOf(t.tab)} aria-current={t.tab === current ? 'page' : undefined}>{t.name}</a>
	{/each}
</nav>

<style>
	.tabs {
		display: flex;
		flex: none;
		align-self: stretch;
		gap: var(--space-1);
	}
	a {
		display: grid;
		place-items: center;
		min-height: max(var(--tap-min), 32px);
		padding: 0 var(--space-3);
		box-shadow: inset 0 0 0 transparent;
		color: var(--text-secondary);
		font-size: var(--text-sm);
		font-weight: 550;
		text-decoration: none;
		white-space: nowrap;
	}
	/* Inside a header short of room (its container is the header). */
	@container (max-width: 680px) {
		a {
			padding: 0 var(--space-2);
		}
	}
	@container (max-width: 540px) {
		.tabs {
			gap: 0;
		}
		a {
			padding: 0 var(--space-1);
		}
	}
	a:hover {
		color: var(--text-primary);
	}
	a[aria-current] {
		box-shadow: inset 0 -2px 0 var(--accent);
		color: var(--text-primary);
	}
	@media (max-width: 720px) {
		.tabs {
			padding: 0 var(--space-2);
			border-bottom: var(--border-width) solid var(--border);
		}
		a {
			flex: 1;
		}
	}
</style>
