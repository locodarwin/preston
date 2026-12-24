<script lang="ts">
	import { resolve } from '$app/paths';
	import { pagePart } from '#lib/pagePart.js';
	import { session } from '#lib/session.svelte.js';
</script>

<svelte:head><title>What takes up room · Preston</title></svelte:head>

<header class="page">
	<h1>What takes up room</h1>
	<a class="back" href={resolve('/(app)/files')}>Back to Files</a>
</header>
{#if session.notebook}
	{#await pagePart(() => import('#lib/tidy/Space.svelte')) then { default: Space }}
		<Space ws={session.notebook.id} />
	{/await}
{/if}

<style>
	.back {
		display: inline-flex;
		align-items: center;
		color: var(--accent-text);
	}
	.back:hover {
		text-decoration: underline;
	}
</style>
