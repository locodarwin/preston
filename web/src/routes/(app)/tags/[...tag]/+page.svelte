<script lang="ts">
	// Every tag there is, as a tree, or one of them with its notes: /tags and /tags/house/roof.
	// What is on this device is what this person may see, so nothing else is counted here.
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { pagePart } from '#lib/pagePart.js';
	import { tagHref } from '#lib/notes.js';
	import { session } from '#lib/session.svelte.js';
	import { engine } from '#lib/sync/engine.svelte.js';

	const ws = $derived(session.notebook?.id ?? '');
	const tag = $derived(page.params.tag ?? '');
</script>

<svelte:head><title>{tag ? `#${tag}` : 'Tags'} · Preston</title></svelte:head>

{#if ws && engine.replica(ws)}
	{#if tag}
		{#await pagePart(() => import('#lib/components/tags/TagNotes.svelte')) then { default: TagNotes }}
			{#key `${ws} ${tag}`}
				<!-- It takes the focus itself, which a reset would take away again. -->
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- tagHref resolves it -->
				<TagNotes {ws} {tag} go={(to) => goto(tagHref(to), { replace: true, reset: false })} />
			{/key}
		{/await}
	{:else}
		{#await pagePart(() => import('#lib/components/tags/TagTree.svelte')) then { default: TagTree }}
			{#key ws}<TagTree {ws} />{/key}
		{/await}
	{/if}
{/if}
