<script lang="ts">
	// The address a link to a note has, ?note=<id>: it finds the subnotebook, or
	// Unfiled, that the note is in now, and goes there. With no note named there is nothing to
	// find, and it goes to the notebook.
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import { noteAddress } from '#lib/notes.js';
	import { session } from '#lib/session.svelte.js';
	import { engine } from '#lib/sync/engine.svelte.js';

	const ws = $derived(session.notebook?.id ?? '');
	const replica = $derived(engine.replica(ws));
	const id = $derived(page.url.searchParams.get('note') ?? '');
	const address = $derived(replica && id ? noteAddress(replica, id) : null);

	$effect(() => {
		if (!id) return void goto(resolve('/(app)'), { replace: true });
		if (!address) return;
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- only to go to
		const to = new URL(address, location.origin);
		// A comment's thread and a heading in the note go with it.
		const thread = page.url.searchParams.get('thread');
		if (thread) to.searchParams.set('thread', thread);
		to.hash = page.url.hash;
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- noteAddress resolved it
		void goto(to, { replace: true });
	});
</script>

<svelte:head><title>Note · Preston</title></svelte:head>

{#if id && !address && engine.hasCopy(ws)}
	<EmptyState
		page
		title="Note not found"
		hint="It may have been deleted, or not be shared with you."
	/>
{/if}
