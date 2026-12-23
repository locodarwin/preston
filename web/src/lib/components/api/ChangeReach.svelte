<script lang="ts">
	// Changing which notebooks a token reaches. The
	// secret stays, and so does whether it may write.
	import type { Schemas } from '../../api/client';
	import Button from '../Button.svelte';
	import Modal from '../files/Modal.svelte';
	import TokenReach from './TokenReach.svelte';

	interface Props {
		token: Schemas['ApiToken'];
		notebooks: { id: string; name: string }[];
		onsave: (notebookIds: string[] | null) => Promise<void>;
		onclose: () => void;
	}

	let { token, notebooks, onsave, onclose }: Props = $props();
	// svelte-ignore state_referenced_locally
	let value = $state<string[] | null>(token.notebookIds ? [...token.notebookIds] : null);
	let busy = $state(false);

	async function save() {
		if (value && !value.length) return;
		busy = true;
		try {
			await onsave(value);
			onclose();
		} finally {
			busy = false;
		}
	}
</script>

<Modal title={`Change what ${token.name} reaches`} {onclose} onsubmit={save}>
	<TokenReach bind:value {notebooks} legend="What it reaches" />
	<p>
		The secret stays the same. {token.canWrite ? 'Read and write' : 'Read only'} stays as it was made.
	</p>
	{#snippet foot()}
		<Button onclick={onclose}>Cancel</Button>
		<Button type="submit" variant="primary" disabled={busy || (value !== null && !value.length)}
			>Save</Button
		>
	{/snippet}
</Modal>
