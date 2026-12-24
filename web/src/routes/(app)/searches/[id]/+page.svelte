<script lang="ts">
	// A saved search's page.
	import { page } from '$app/state';
	import { pagePart } from '#lib/pagePart.js';
	import { session } from '#lib/session.svelte.js';
	import { engine } from '#lib/sync/engine.svelte.js';

	const ws = $derived(session.notebook?.id ?? '');
	const id = $derived(page.params.id ?? '');
	const replica = $derived(engine.replica(ws));
	const name = $derived(replica?.searches().find((s) => s.id === id)?.name);
</script>

<svelte:head><title>{name ?? 'Saved search'} · Preston</title></svelte:head>

{#if replica}
	{#await pagePart(() => import('#lib/components/find/SavedSearch.svelte')) then { default: SavedSearch }}
		{#key `${ws} ${id}`}<SavedSearch {ws} {id} />{/key}
	{/await}
{/if}
