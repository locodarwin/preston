<script lang="ts">
	// An address nothing answers to, or a page that could not be shown.
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import Button from '#lib/components/Button.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';

	const missing = $derived(page.status === 404);
	const title = $derived(missing ? 'Page not found' : 'This page could not be opened');
</script>

<svelte:head><title>{title} · Preston</title></svelte:head>

<main>
	<EmptyState
		page
		{title}
		hint={missing
			? 'Nothing in Preston has this address.'
			: 'Your writing is safe. Reload to try again.'}
	/>
	<p>
		{#if !missing}
			<Button variant="primary" onclick={() => location.reload()}>Reload</Button>
		{/if}
		<a href={resolve('/(app)')}>Go to your notebook</a>
	</p>
</main>

<style>
	main {
		min-height: 100dvh;
		background: var(--surface-0);
	}
	p {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: center;
		gap: var(--space-4);
		/* Under the words, which are in the middle of half the screen. */
		margin-top: -18vh;
	}
	a {
		display: inline-flex;
		align-items: center;
		min-height: var(--tap-min);
		color: var(--accent-text);
		font-weight: 550;
	}
</style>
