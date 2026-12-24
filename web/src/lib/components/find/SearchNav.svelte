<script lang="ts">
	// The sidebar's saved searches, there only once this person has one.
	import Search from '@lucide/svelte/icons/search';
	import { page } from '$app/state';
	import { menu, searchActions } from '../../contextMenu.svelte';
	import { searchHref } from '../../notes';
	import { session } from '../../session.svelte';
	import { engine } from '../../sync/engine.svelte';
	import NavSection from '../NavSection.svelte';

	const ws = $derived(session.notebook?.id ?? '');
	const searches = $derived(engine.replica(ws)?.searches() ?? []);
</script>

{#if searches.length}
	<NavSection
		id="searches"
		title="Saved searches"
		items={searches}
		addLabel=""
		onmove={(id, by) => import('../../sync/searches').then((m) => m.moveSearch(ws, id, by))}
	>
		{#snippet row(s, keys)}
			{@const href = searchHref(s.id)}
			<!-- eslint-disable svelte/no-navigation-without-resolve -- searchHref resolves it -->
			<a
				{href}
				{...keys}
				use:menu={searchActions(ws, s.id)}
				aria-current={page.url.pathname === href ? 'page' : undefined}
				><Search size={16} /><span class="name">{s.name}</span></a
			>
			<!-- eslint-enable svelte/no-navigation-without-resolve -->
		{/snippet}
	</NavSection>
{/if}
