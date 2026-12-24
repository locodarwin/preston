<script lang="ts">
	// What to call a version of a note, or the note as it is now, in its history.
	import { untrack } from 'svelte';
	import { messageOf } from '../../api/client';
	import Button from '../Button.svelte';
	import { LONGEST_NAME } from './name';

	interface Props {
		/** What it is called already. */
		name?: string;
		/** Gives it the name, or takes it off with an empty one. */
		onname: (name: string) => Promise<void>;
		oncancel: () => void;
	}
	let { name = '', onname, oncancel }: Props = $props();
	const uid = $props.id();
	let value = $state(untrack(() => name));
	let busy = $state(false);
	let error = $state('');

	async function save(to: string) {
		if (busy) return;
		busy = true;
		error = '';
		try {
			await onname(to);
		} catch (err) {
			error = messageOf(err);
		}
		busy = false;
	}
	function submit(e: SubmitEvent) {
		e.preventDefault();
		const to = value.trim();
		if (to && to !== name) void save(to);
		else if (to) oncancel();
	}
	function keys(e: KeyboardEvent) {
		if (e.key !== 'Escape') return;
		// Only this, and not the history around it.
		e.preventDefault();
		e.stopPropagation();
		oncancel();
	}
	const focus = (el: HTMLInputElement) => el.select();
</script>

<form class="naming" onsubmit={submit}>
	<label for="{uid}-name">Name</label>
	<input
		id="{uid}-name"
		bind:value
		maxlength={LONGEST_NAME}
		placeholder="Before the rewrite"
		autocomplete="off"
		aria-describedby={error ? `${uid}-error` : undefined}
		onkeydown={keys}
		{@attach focus}
	/>
	<div class="do">
		<Button size="sm" variant="primary" type="submit" disabled={busy || !value.trim()}>Save</Button>
		<Button size="sm" onclick={oncancel}>Cancel</Button>
		{#if name}
			<Button size="sm" disabled={busy} onclick={() => void save('')}>Remove the name</Button>
		{/if}
	</div>
	{#if error}<p id="{uid}-error" role="alert">{error}</p>{/if}
</form>

<style>
	.naming {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
	}
	label {
		font-size: var(--text-sm);
		font-weight: 550;
	}
	input {
		flex: 1 1 200px;
		min-width: 0;
		min-height: max(var(--tap-min), 32px);
		padding: 0 var(--space-3);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--input-radius);
		background: var(--input-bg);
		color: var(--input-text);
	}
	.do {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}
	p {
		flex-basis: 100%;
		margin: 0;
		color: var(--danger);
		font-size: var(--text-sm);
	}
	@media (max-width: 720px) {
		input {
			min-height: var(--touch-target);
		}
	}
</style>
