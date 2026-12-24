<script lang="ts">
	import { pagePart } from '#lib/pagePart.js';
	import { session } from '#lib/session.svelte.js';
</script>

<svelte:head><title>Tidy · Preston</title></svelte:head>

<header class="page"><h1>Tidy</h1></header>
{#if session.notebook}
	{#await pagePart(() => import('#lib/tidy/Tidy.svelte')) then { default: Tidy }}
		<Tidy ws={session.notebook.id} />
	{/await}
{/if}
