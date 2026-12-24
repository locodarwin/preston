<script lang="ts">
	import { pagePart } from '#lib/pagePart.js';
	import { session } from '#lib/session.svelte.js';
</script>

<svelte:head><title>Find and replace · Preston</title></svelte:head>

<header class="page"><h1>Find and replace</h1></header>
{#if session.notebook}
	{#await pagePart(() => import('#lib/find/ReplaceAll.svelte')) then { default: ReplaceAll }}
		<ReplaceAll ws={session.notebook.id} />
	{/await}
{/if}
