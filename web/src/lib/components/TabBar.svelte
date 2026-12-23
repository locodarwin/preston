<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import Archive from '@lucide/svelte/icons/archive';
	import LibraryBig from '@lucide/svelte/icons/library-big';
	import Search from '@lucide/svelte/icons/search';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { ui } from '../ui.svelte';

	// The phone's main navigation, at the bottom of the screen. The app
	// layout shows it only on a phone; the style guide always (inline).
	let { inline = false }: { inline?: boolean } = $props();

	const library = resolve('/(app)');
	const tabs = [
		{ href: library, label: 'Library', icon: LibraryBig },
		{ href: resolve('/(app)/archive'), label: 'Archive', icon: Archive },
		{ href: resolve('/(app)/trash'), label: 'Trash', icon: Trash2 }
	];
	// Library is current on the pages it leads to as well.
	const current = (href: string) => {
		const at = page.url.pathname;
		return at === href || (href === library && /^\/(projects|series)\//.test(at));
	};
</script>

<nav class="tabs" class:inline aria-label="Main">
	{#each tabs as tab (tab.href)}
		<a href={tab.href} aria-current={current(tab.href) ? 'page' : undefined}>
			<tab.icon size={20} />
			<span>{tab.label}</span>
		</a>
	{/each}
	<!-- Search is the palette, which finds projects, series and sections
	     and runs every command. -->
	<button type="button" onclick={() => ui.open('palette')}>
		<Search size={20} />
		<span>Search</span>
	</button>
</nav>

<style>
	.tabs {
		display: none;
		grid-auto-flow: column;
		grid-auto-columns: 1fr;
		padding-bottom: env(safe-area-inset-bottom);
		background: var(--tabbar-bg);
		border-top: var(--border-width) solid var(--border);
	}
	.tabs.inline {
		display: grid;
		padding-bottom: 0;
	}
	@media (max-width: 720px) {
		.tabs {
			display: grid;
		}
	}
	a,
	button {
		display: grid;
		justify-items: center;
		align-content: start;
		gap: 2px;
		min-height: var(--tabbar-height);
		padding: var(--space-2) 0 0;
		border: none;
		background: none;
		font-size: var(--text-xs);
		color: var(--text-secondary);
		cursor: pointer;
	}
	a[aria-current='page'] {
		color: var(--tabbar-active);
		font-weight: 650;
	}
</style>
