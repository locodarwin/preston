<script lang="ts">
	// This person's notes that are in no subnotebook, at the one open
	// (?note=<id>). Nobody else sees them, in a shared notebook either.
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { MediaQuery } from 'svelte/reactivity';
	import PlaceHead from '#lib/components/PlaceHead.svelte';
	import { noteByItself } from '#lib/noteWindow.js';
	import { pagePart } from '#lib/pagePart.js';
	import { UNFILED } from '#lib/notes.js';
	import { session } from '#lib/session.svelte.js';
	import { engine } from '#lib/sync/engine.svelte.js';

	const phone = new MediaQuery('max-width: 720px');
	const ws = $derived(session.notebook?.id ?? '');
	const asked = $derived(page.url.searchParams.get('note'));
	const template = $derived(page.url.searchParams.get('template'));
	const reading = $derived((phone.current && !!(asked || template)) || noteByItself());

	function go(to: Record<string, string | null>, replace = false) {
		const u = new URL(page.url.href);
		for (const [key, value] of Object.entries(to))
			if (value) u.searchParams.set(key, value);
			else u.searchParams.delete(key);
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same page, new query
		return goto(u, { reset: false, replace });
	}
</script>

<svelte:head><title>{UNFILED} · Preston</title></svelte:head>

{#if ws && engine.replica(ws)}
	<div class="unfiled" data-screen>
		{#if !reading}
			<PlaceHead
				title={UNFILED}
				phone={phone.current}
				only={session.local ? '' : 'Nobody else sees these'}
			/>
		{/if}
		<div class="body">
			{#await pagePart(() => import('#lib/components/notes/Notes.svelte')) then { default: Notes }}
				{#key ws}<Notes
						{ws}
						subnotebookId={null}
						noteId={asked}
						{template}
						heading={reading ? 'h1' : 'h2'}
						{go}
					/>{/key}
			{/await}
		</div>
	</div>
{/if}

<style>
	/* One screen tall, less what the layout puts over it. */
	.unfiled {
		display: flex;
		flex-direction: column;
		height: calc(100% - var(--above, 0px));
		min-height: 0;
	}
	.body {
		display: flex;
		flex: 1;
		min-height: 0;
	}
	.body > :global(*) {
		flex: 1;
		min-width: 0;
	}
</style>
