<script lang="ts">
	// A line to copy, such as an address, also where the browser won't copy.
	import Copy from '@lucide/svelte/icons/copy';
	import { copyText } from '../../clipboard';
	import { uuid } from '../../uuid';
	import Button from '../Button.svelte';

	let { label, value }: { label: string; value: string } = $props();
	let input = $state<HTMLInputElement>();
	let status = $state('');
	const id = `line-${uuid()}`;

	async function copy() {
		if (await copyText(value, input)) status = 'Copied';
		else {
			input?.select();
			status = 'Copying did not work here. It is selected; copy it from the field.';
		}
	}
</script>

<div class="line">
	<label for={id}>{label}</label>
	<div class="row">
		<input
			{id}
			bind:this={input}
			readonly
			{value}
			spellcheck="false"
			onfocus={(e) => e.currentTarget.select()}
		/>
		<Button title="Copy it" aria-label="Copy, {label}" onclick={copy}><Copy size={15} />Copy</Button
		>
	</div>
	<p class="status" role="status">{status}</p>
</div>

<style>
	.line {
		display: grid;
		gap: var(--space-1);
		max-width: 40rem;
		font-size: var(--text-sm);
	}
	label {
		font-size: var(--text-xs);
		font-weight: 600;
		color: var(--text-secondary);
	}
	.row {
		display: flex;
		gap: var(--space-2);
	}
	input {
		flex: 1;
		min-width: 0;
		height: calc(32px * var(--control-scale));
		padding: 0 calc(var(--space-2) - 1px);
		border: var(--border-width) solid var(--border-control);
		border-radius: var(--radius-md);
		background: var(--surface-1);
		font-family: var(--font-mono);
		font-size: var(--text-sm);
	}
	.status {
		min-height: 1.2em;
		font-size: var(--text-xs);
		color: var(--text-secondary);
	}
</style>
