<script lang="ts">
	// This person's daily notes, at today's, at another day (?day=2026-12-21) or at
	// another note kept with them (?note=<id>). A phone has the days at ?day=list.
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { MediaQuery } from 'svelte/reactivity';
	import { pagePart } from '#lib/pagePart.js';
	import { session } from '#lib/session.svelte.js';
	import { engine } from '#lib/sync/engine.svelte.js';

	const phone = new MediaQuery('max-width: 720px');
	const ws = $derived(session.notebook?.id ?? '');

	function go(to: Record<string, string | null>, replace = false) {
		const u = new URL(page.url.href);
		for (const [key, value] of Object.entries(to))
			if (value) u.searchParams.set(key, value);
			else u.searchParams.delete(key);
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same page, new query
		return goto(u, { reset: false, replace });
	}
</script>

<svelte:head><title>Today · Preston</title></svelte:head>

{#if ws && engine.replica(ws)}
	{#await pagePart(() => import('#lib/components/notes/DailyNotes.svelte')) then { default: DailyNotes }}
		{#key ws}<DailyNotes
				{ws}
				phone={phone.current}
				asked={page.url.searchParams.get('day')}
				noteId={page.url.searchParams.get('note')}
				template={page.url.searchParams.get('template')}
				{go}
			/>{/key}
	{/await}
{/if}
