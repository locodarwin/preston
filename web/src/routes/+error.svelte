<script lang="ts">
	// An address nothing answers to, or a page that could not be shown.
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import Button from '#lib/components/Button.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import { NEEDS_CONNECTION } from '#lib/part.js';

	const missing = $derived(page.status === 404);
	/** Its part of the app is not on this device: loading all of it again would need a connection too. */
	const isAway = $derived(page.error?.message === NEEDS_CONNECTION);
	const title = $derived(missing ? 'Page not found' : 'This page could not be opened');
</script>

<svelte:head><title>{title} · Preston</title></svelte:head>

<main>
	<EmptyState
		page
		{title}
		hint={missing
			? 'Nothing in Preston has this address.'
			: isAway
				? `${NEEDS_CONNECTION} Your writing is safe.`
				: 'Your writing is safe. Reload to try again.'}
	/>
	<p>
		{#if isAway}
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- the address it is at -->
			<Button variant="primary" onclick={() => goto(page.url.href, { replaceState: true })}
				>Try again</Button
			>
		{:else if !missing}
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
