<script lang="ts">
	// Which of the notes picked the others are merged into.
	import { noteTitle } from '../../notes';
	import type { Note } from '../../sync/entities';
	import Button from '../Button.svelte';
	import Modal from '../files/Modal.svelte';

	interface Props {
		/** The notes, in the order of their list. */
		notes: Note[];
		onclose: () => void;
		onmerge: (into: Note, others: Note[]) => Promise<unknown>;
	}
	let { notes, onclose, onmerge }: Props = $props();
	const uid = $props.id();
	let chosen = $state('');
	const into = $derived(notes.find((n) => n.id === chosen) ?? notes[0]);
	let busy = $state(false);

	async function merge() {
		if (busy) return;
		busy = true;
		const others = notes.filter((n) => n !== into);
		await onmerge(into, others);
		onclose();
	}
</script>

<Modal title={`Merge ${notes.length} notes`} {onclose} onsubmit={() => void merge()}>
	<label for="{uid}-into">Into</label>
	<select id="{uid}-into" value={into.id} onchange={(e) => (chosen = e.currentTarget.value)}>
		{#each notes as n (n.id)}<option value={n.id}>{noteTitle(n)}</option>{/each}
	</select>
	<p>
		The text of the others goes at its end, each under its title, with their pictures, fields, tags
		and comments. Links to them will lead here. The others then go to the trash as they are.
	</p>
	{#snippet foot()}
		<Button onclick={onclose}>Cancel</Button>
		<Button type="submit" variant="primary" disabled={busy}>Merge</Button>
	{/snippet}
</Modal>

<style>
	label {
		display: block;
		margin-bottom: var(--space-1);
		font-size: var(--text-sm);
		font-weight: 600;
	}
	select {
		width: 100%;
		min-height: max(var(--tap-min), 32px);
		padding: 0 var(--space-2);
		border: var(--border-width) solid var(--border-strong);
		border-radius: var(--radius-md);
		background: var(--input-bg);
		color: var(--text-primary);
		font: inherit;
	}
	p {
		margin: var(--space-3) 0 0;
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
</style>
