<script lang="ts">
	// Asks for a name: a field's, or a template's.
	import Button from '../Button.svelte';
	import Modal from '../files/Modal.svelte';

	interface Props {
		title: string;
		label: string;
		value: string;
		action: string;
		onclose: () => void;
		onname: (name: string) => void;
	}
	let { title, label, value, action, onclose, onname }: Props = $props();
	const uid = $props.id();
	let name = $derived(value);
	let tried = $state(false);
	let input = $state<HTMLInputElement>();
	$effect(() => {
		input?.focus();
		input?.select();
	});
	function save() {
		tried = true;
		if (!name.trim()) return input?.focus();
		// Before it closes, while what it names is still known.
		onname(name.trim());
		onclose();
	}
</script>

<Modal {title} {onclose} onsubmit={save} top>
	<label class="field">
		<span>{label}</span>
		<input
			type="text"
			autocomplete="off"
			maxlength="100"
			bind:this={input}
			bind:value={name}
			aria-invalid={tried && !name.trim() ? 'true' : undefined}
			aria-describedby={tried && !name.trim() ? `${uid}-problem` : undefined}
		/>
	</label>
	{#if tried && !name.trim()}<p id="{uid}-problem" class="problem">Enter a name.</p>{/if}
	{#snippet foot()}
		<Button onclick={onclose}>Cancel</Button>
		<Button type="submit" variant="primary">{action}</Button>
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
	.field input {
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
