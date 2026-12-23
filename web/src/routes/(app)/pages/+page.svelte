<script lang="ts">
	// The address a link to a page has, ?page=<id>: it finds the project, or
	// Unfiled, that the page is in now, and goes there.
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import { pageAddress } from '#lib/pages.js';
	import { session } from '#lib/session.svelte.js';
	import { engine } from '#lib/sync/engine.svelte.js';

	const ws = $derived(session.library?.id ?? '');
	const replica = $derived(engine.replica(ws));
	const id = $derived(page.url.searchParams.get('page') ?? '');
	const address = $derived(replica && id ? pageAddress(replica, id) : null);

	$effect(() => {
		if (!address) return;
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- only to go to
		const to = new URL(address, location.origin);
		// A comment's thread and a heading in the page go with it.
		const thread = page.url.searchParams.get('thread');
		if (thread) to.searchParams.set('thread', thread);
		to.hash = page.url.hash;
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- pageAddress resolved it
		void goto(to, { replace: true });
	});
</script>

<svelte:head><title>Note · Preston</title></svelte:head>

{#if !address && engine.hasCopy(ws)}
	<EmptyState
		page
		title="Note not found"
		hint="It may have been deleted, or not be shared with you."
	/>
{/if}
