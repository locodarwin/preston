<script lang="ts">
	// The other names of what a note is about.
	import X from '@lucide/svelte/icons/x';
	import { announce } from '../../announce.svelte';
	import type { Note } from '../../sync/entities';
	import { setAliases } from '../../sync/notes';

	interface Props {
		ws: string;
		note: Note;
		locked: boolean;
		/** Starts in the field for a name. */
		focus?: boolean;
	}
	let { ws, note, locked, focus = false }: Props = $props();

	let typed = $state('');
	let input = $state<HTMLInputElement>();
	$effect(() => {
		if (focus) input?.focus();
	});

	function add() {
		const names = typed.split('\n').filter((n) => n.trim());
		typed = '';
		if (!names.length) return;
		void setAliases(ws, note.id, [...note.aliases, ...names]);
		announce(`Added ${names.join(', ')}`);
	}
	function remove(name: string) {
		void setAliases(
			ws,
			note.id,
			note.aliases.filter((n) => n !== name)
		);
		announce(`Removed ${name}`);
		input?.focus();
	}
</script>

<div class="names">
	{#each note.aliases as name (name)}
		<span class="name"
			>{name}{#if !locked}<button
					type="button"
					aria-label={`Remove the name ${name}`}
					title="Remove"
					onclick={() => remove(name)}><X size={12} /></button
				>{/if}</span
		>
	{/each}
	{#if !locked && note.aliases.length < 50}
		<input
			type="text"
			maxlength="200"
			autocomplete="off"
			aria-label="Another name"
			placeholder="Add a name"
			bind:this={input}
			bind:value={typed}
			onblur={add}
			onkeydown={(e) => {
				if (e.key === 'Enter' && !e.isComposing) {
					e.preventDefault();
					add();
				}
			}}
		/>
	{/if}
</div>

<style>
	.names {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-1);
		min-height: max(var(--tap-min), 30px);
		padding: 0 var(--space-2);
	}
	.name {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		max-width: 100%;
		padding: 2px var(--space-2);
		border-radius: var(--radius-full);
		background: var(--surface-2);
		overflow-wrap: anywhere;
	}
	button {
		display: grid;
		place-items: center;
		width: max(var(--tap-min), 24px);
		height: max(var(--tap-min), 24px);
		margin: -4px -6px -4px 0;
		border: none;
		border-radius: var(--radius-full);
		background: none;
		color: var(--text-secondary);
		cursor: pointer;
	}
	button:hover {
		color: var(--text-primary);
	}
	input {
		flex: 1;
		min-width: 110px;
		min-height: max(var(--tap-min), 28px);
		padding: 0 var(--space-1);
		border: none;
		border-radius: var(--radius-sm);
		background: none;
		color: var(--text-primary);
		font: inherit;
	}
</style>
