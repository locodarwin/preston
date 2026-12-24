<script lang="ts">
	// Exports a notebook, a subnotebook or some notes.
	import { messageOf } from '../../api/client';
	import { saveExport } from '../../sync/exchange';
	import { toasts } from '../../toasts.svelte';
	import { ui } from '../../ui.svelte';
	import Button from '../Button.svelte';
	import Checkbox from '../Checkbox.svelte';
	import HelpLink from '../help/HelpLink.svelte';
	import ExchangeDialog from './ExchangeDialog.svelte';

	const what = ui.exporting;
	const close = () => ui.overlay === 'export' && ui.close();
	let history = $state(false);
	let busy = $state(false);
	let error = $state('');

	async function save() {
		if (busy) return;
		busy = true;
		error = '';
		try {
			await saveExport(what, history);
			toasts.show(`Exporting ${what.name}. Your browser saves the file.`);
			close();
		} catch (err) {
			error = messageOf(err);
		} finally {
			busy = false;
		}
	}
</script>

<ExchangeDialog title="Export {what.name}" onclose={close} onsubmit={() => void save()}>
	<p>
		A .zip with each note as a Markdown file, in folders as the notes are, and its pictures,
		drawings and files beside it. Any program can read it, and Preston can import it whole into any
		notebook.
	</p>
	<Checkbox label="Earlier versions too" bind:checked={history} />
	{#if !what.subnotebookId && !what.noteIds}
		<p>What others have in their Unfiled, and subnotebooks you can't see, are not in it.</p>
	{/if}
	<p><HelpLink topic="import-and-export">About exports</HelpLink></p>
	{#if error}<p class="error" role="alert">{error}</p>{/if}
	{#snippet foot()}
		<Button type="submit" variant="primary" disabled={busy}>Export</Button>
		<Button onclick={close}>Cancel</Button>
	{/snippet}
</ExchangeDialog>

<style>
	.error {
		color: var(--danger) !important;
	}
</style>
