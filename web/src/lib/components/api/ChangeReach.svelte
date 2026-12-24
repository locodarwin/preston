<script lang="ts">
	// Changing what a token reaches. The
	// secret stays, and so does whether it may write.
	import type { Schemas } from '../../api/client';
	import { placesOfToken, type Place } from '../../agentPlaces';
	import Button from '../Button.svelte';
	import Modal from '../files/Modal.svelte';
	import TokenReach from './TokenReach.svelte';

	interface Props {
		token: Schemas['ApiToken'];
		notebooks: Schemas['Notebook'][];
		onsave: (value: Place[] | null) => Promise<void>;
		onclose: () => void;
	}

	let { token, notebooks, onsave, onclose }: Props = $props();
	// svelte-ignore state_referenced_locally
	let value = $state<Place[] | null>(placesOfToken(token));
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
