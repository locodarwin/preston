<script lang="ts">
	// Asks which page: for a field that links to one, and for where a page
	// moves to.
	import type { Page } from '../../sync/entities';
	import type { ShownSpace } from '../../sync/spaces';
	import Button from '../Button.svelte';
	import Modal from '../files/Modal.svelte';
	import PageChoice, { type Picked } from './PageChoice.svelte';

	interface Props {
		ws: string;
		title: string;
		label: string;
		spaces?: ShownSpace[];
		tops?: boolean;
		except?: (page: Page) => boolean;
		/** What takes away the page there is, if one can be. */
		clear?: string;
		onpick: (picked: Picked | null) => void;
		onclose: () => void;
	}
	let { ws, title, label, spaces, tops, except, clear, onpick, onclose }: Props = $props();
	const pick = (picked: Picked | null) => {
		// Before it closes, while what it was asked for is still known.
		onpick(picked);
		onclose();
	};
</script>

<Modal {title} wide top {onclose}>
	<PageChoice {ws} {label} {spaces} {tops} {except} autofocus onpick={pick} />
	{#snippet foot()}
		{#if clear}<Button variant="ghost" onclick={() => pick(null)}>{clear}</Button>{/if}
		<Button onclick={onclose}>Cancel</Button>
	{/snippet}
</Modal>
