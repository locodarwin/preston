<script lang="ts">
	import type { CommandId } from '../keys/commands';
	import Kbd from './Kbd.svelte';

	interface Props {
		title: string;
		hint: string;
		command?: CommandId;
		/** The page has nothing else, so this is its heading. */
		page?: boolean;
	}

	let { title, hint, command, page = false }: Props = $props();
</script>

<div class="empty">
	<svelte:element this={page ? 'h1' : 'h2'} class="title">{title}</svelte:element>
	<p>
		{hint}
		{#if command}<Kbd {command} />{/if}
	</p>
</div>

<style>
	.empty {
		display: grid;
		place-content: center;
		gap: var(--space-2);
		min-height: 50vh;
		padding: 0 var(--space-5);
		text-align: center;
	}
	.title {
		font-size: var(--text-xl);
	}
	p {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: var(--space-2);
		color: var(--text-secondary);
		text-wrap: balance;
	}
</style>
