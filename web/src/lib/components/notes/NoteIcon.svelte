<script lang="ts">
	// The icon of one note.
	import FileText from '@lucide/svelte/icons/file-text';
	import { noteTitle } from '../../notes';
	import type { Note } from '../../sync/entities';
	import { setNoteIcon } from '../../sync/notes';
	import Button from '../Button.svelte';
	import Modal from '../files/Modal.svelte';
	import IconChoice from '../IconChoice.svelte';

	let { ws, note, onclose }: { ws: string; note: Note; onclose: () => void } = $props();
	// Read once, as it opens.
	// svelte-ignore state_referenced_locally
	const had = $state.snapshot(note);
	let icon = $state(had.icon);

	async function save() {
		if (icon !== had.icon) await setNoteIcon(ws, had.id, icon);
		onclose();
	}
</script>

<Modal title={`Icon of "${noteTitle(had)}"`} wide {onclose} onsubmit={() => void save()}>
	<IconChoice bind:value={icon} usual={FileText} />
	{#snippet foot()}
		<Button onclick={onclose}>Cancel</Button>
		<Button type="submit" variant="primary">Save</Button>
	{/snippet}
</Modal>
