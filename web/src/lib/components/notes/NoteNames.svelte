<script lang="ts">
	// The other names of what a note is about.
	import X from '@lucide/svelte/icons/x';
	import { untrack } from 'svelte';
	import { announce } from '../../announce.svelte';
	import { engine } from '../../sync/engine.svelte';
	import type { Note } from '../../sync/entities';
	import { openText, Steady } from '../../sync/openTexts';
	import { cleanNames, setAliases } from '../../sync/notes';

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

	// What is in the field is saved while it is typed, as it stands, and stays in the field:
	// more typed there takes its place.
	let kept = $state.raw<string[]>([]);
	const shown = $derived(note.aliases.filter((n) => !kept.includes(n)));
	// The note it was opened for: by the time it goes, another may be showing.
	const id = untrack(() => note.id);
	function save(): string[] {
		const names = cleanNames(typed.split('\n'));
		if (names.join('\n') === kept.join('\n')) return names;
		const now = engine.replica(ws)?.note(id)?.aliases ?? [];
		const had = now.filter((n) => !kept.includes(n));
		const next = cleanNames([...had, ...names]);
		// A name that the note has already is nothing to save.
		if (!kept.length && next.join('\n') === now.join('\n')) return names;
		// It takes the place of what was saved of it before, also where that is not in this list
		// just now, as one from another device came in its place.
		void setAliases(ws, id, next, {
			typing: true,
			from: { aliases: [...had, ...kept] }
		});
		kept = names.filter((n) => !had.includes(n));
		return names;
	}
	const saving = new Steady(() => void save());
	function add() {
		saving.save();
		if (!typed && !kept.length) return;
		const names = save();
		typed = '';
		kept = [];
		engine.typed();
		if (names.length) announce(`Added ${names.join(', ')}`);
	}
	$effect(() => openText(saving));
	$effect(() => () => add());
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
	{#each shown as name (name)}
		<span class="name"
			>{name}{#if !locked}<button
					type="button"
					aria-label={`Remove the name ${name}`}
					title="Remove"
					onclick={() => remove(name)}><X size={12} /></button
				>{/if}</span
		>
	{/each}
	{#if !locked && shown.length < 50}
		<input
			type="text"
			maxlength="200"
			autocomplete="off"
			aria-label="Another name"
			placeholder="Add a name"
			bind:this={input}
			bind:value={typed}
			oninput={() => saving.typed()}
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
