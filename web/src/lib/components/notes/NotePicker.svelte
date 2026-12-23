<script lang="ts">
	// Asks which note: for a field that links to one, and for where a note
	// moves to.
	import type { Note } from '../../sync/entities';
	import Button from '../Button.svelte';
	import Modal from '../files/Modal.svelte';
	import NoteChoice, { type Picked } from './NoteChoice.svelte';

	interface Props {
		ws: string;
		title: string;
		label: string;
		places?: (string | null)[];
		tops?: boolean;
		except?: (note: Note) => boolean;
		/** What takes away the note there is, if one can be. */
		clear?: string;
		onpick: (picked: Picked | null) => void;
		onclose: () => void;
	}
	let { ws, title, label, places, tops, except, clear, onpick, onclose }: Props = $props();
	const pick = (picked: Picked | null) => {
		// Before it closes, while what it was asked for is still known.
		onpick(picked);
		onclose();
	};
</script>

<Modal {title} wide top {onclose}>
	<NoteChoice {ws} {label} {places} {tops} {except} autofocus onpick={pick} />
	{#snippet foot()}
		{#if clear}<Button variant="ghost" onclick={() => pick(null)}>{clear}</Button>{/if}
		<Button onclick={onclose}>Cancel</Button>
	{/snippet}
</Modal>
