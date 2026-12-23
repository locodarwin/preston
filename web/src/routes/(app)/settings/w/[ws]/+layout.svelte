<script lang="ts">
	import { resolve } from '$app/paths';
	import { session } from '#lib/session.svelte.js';
	import { settingsNotebook } from '#lib/settingsNotebook.svelte.js';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();
	// An address can name a notebook this person has left, or never had.
	const ws = $derived(settingsNotebook());
</script>

{#if ws}
	{@render children()}
{:else if session.notebooks.length}
	<section>
		<h2>Not one of your notebooks</h2>
		<p class="hint">
			This address is for a notebook you are not in, or one that was deleted. Pick one of yours
			under Notebook in Settings.
		</p>
		<div><a class="link" href={resolve('/(app)/settings')}>Go to Settings</a></div>
	</section>
{/if}

<style>
	.link {
		color: var(--accent-text);
		font-weight: 550;
	}
</style>
