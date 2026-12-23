<script lang="ts">
	// Adds a field to one page, or to a template.
	import type { FieldKind } from '../../sync/entities';
	import Button from '../Button.svelte';
	import Modal from '../files/Modal.svelte';
	import { KIND_LABELS, OWN_KINDS } from './fieldKinds';

	interface Props {
		kinds?: FieldKind[];
		onclose: () => void;
		onadd: (field: { name: string; kind: FieldKind }) => void;
	}
	let { kinds = OWN_KINDS, onclose, onadd }: Props = $props();
	const uid = $props.id();
	let name = $state('');
	let kind = $state<FieldKind>('short_text');
	let tried = $state(false);
	let input = $state<HTMLInputElement>();
	$effect(() => input?.focus());
	function add() {
		tried = true;
		if (!name.trim()) return input?.focus();
		onadd({ name: name.trim(), kind });
		onclose();
	}
</script>

<Modal title="Add a field" {onclose} onsubmit={add} top>
	<label class="field">
		<span>Name</span>
		<input
			type="text"
			autocomplete="off"
			maxlength="100"
			placeholder="Age, Home, First seen"
			bind:this={input}
			bind:value={name}
			aria-invalid={tried && !name.trim() ? 'true' : undefined}
			aria-describedby={tried && !name.trim() ? `${uid}-problem` : undefined}
		/>
	</label>
	{#if tried && !name.trim()}<p id="{uid}-problem" class="problem">Enter a name.</p>{/if}
	<label class="field">
		<span>Holds</span>
		<select bind:value={kind}>
			{#each kinds as k (k)}<option value={k}>{KIND_LABELS[k]}</option>{/each}
		</select>
	</label>
	{#snippet foot()}
		<Button onclick={onclose}>Cancel</Button>
		<Button type="submit" variant="primary">Add field</Button>
	{/snippet}
</Modal>

<style>
	.field {
		display: grid;
		gap: var(--space-1);
	}
	.field span {
		font-size: var(--text-sm);
		font-weight: 550;
	}
	input,
	select {
		width: 100%;
		min-height: max(var(--tap-min), 34px);
		padding: 0 var(--space-3);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--radius-md);
		background: var(--input-bg);
		color: var(--input-text);
	}
	.problem {
		color: var(--danger) !important;
	}
</style>
