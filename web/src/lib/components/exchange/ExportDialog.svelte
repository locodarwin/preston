<script lang="ts">
	// Exports a notebook, a subnotebook or some notes: as Markdown with everything there is, which
	// the server writes, or as pages, print or Word, which are made here.
	import { onDestroy } from 'svelte';
	import { messageOf } from '../../api/client';
	import type { Format } from '../../export/files';
	import { fileSize } from '../../fileSize';
	import { saveBlob } from '../../pictureAddress';
	import { fetchExport, saveExport } from '../../sync/exchange';
	import { toasts } from '../../toasts.svelte';
	import { ui } from '../../ui.svelte';
	import Button from '../Button.svelte';
	import Checkbox from '../Checkbox.svelte';
	import HelpLink from '../help/HelpLink.svelte';
	import ExchangeDialog from './ExchangeDialog.svelte';
	import Progress from './Progress.svelte';

	const what = ui.exporting;
	const uid = $props.id();
	const close = () => ui.overlay === 'export' && ui.close();

	type Choice = 'markdown' | Format;
	const CHOICES: { id: Choice; name: string; says: string }[] = [
		{
			id: 'markdown',
			name: 'Markdown, with everything',
			says: 'A .zip with each note as a text file any program can read, and its pictures, drawings and files beside it. Preston can import it whole into any notebook.'
		},
		{
			id: 'html',
			name: 'Web pages',
			says: 'To read in any browser, without Preston. A note with only pictures is one file; more are a .zip of pages that lead to one another.'
		},
		{
			id: 'print',
			name: 'PDF or print',
			says: 'All of it one after another. Choose Save as PDF in the window that opens.'
		},
		{
			id: 'word',
			name: 'Word document',
			says: 'A .docx with headings, lists, tables and pictures.'
		}
	];
	let choice = $state<Choice>('markdown');
	let history = $state(false);
	let working = $state<{ label: string; value: number } | null>(null);
	let error = $state('');
	let job: AbortController | undefined;
	onDestroy(() => job?.abort());

	async function save() {
		if (working) return;
		const { signal } = (job = new AbortController());
		error = '';
		working = { label: 'Getting the notes…', value: 0 };
		try {
			if (choice === 'markdown') {
				await saveExport(what, history);
				toasts.show(`Exporting ${what.name}. Your browser saves the file.`);
				return close();
			}
			const zip = await fetchExport(what, {
				signal,
				onProgress: (n) => (working = { label: `Getting the notes… ${fileSize(n)}`, value: 0 })
			});
			const { printPage, runExport } = await import('../../export/run');
			const made = await runExport(zip, choice, {
				signal,
				onProgress: (value) => (working = { label: 'Making the file…', value })
			});
			signal.throwIfAborted();
			const isPrinted = choice === 'print';
			close();
			if (isPrinted) await printPage(new TextDecoder().decode(made.bytes));
			else {
				saveBlob(new Blob([made.bytes as BlobPart]), made.name);
				toasts.show(`Exported ${made.name}`);
			}
		} catch (err) {
			if (!signal.aborted) error = messageOf(err);
		} finally {
			working = null;
		}
	}
</script>

<ExchangeDialog
	title="Export {what.name}"
	onclose={close}
	onsubmit={() => void save()}
	step={working ? 'working' : 'choose'}
>
	{#if working}
		<Progress label={working.label} value={working.value} />
	{:else}
		<fieldset>
			<legend class="visually-hidden">What kind of file</legend>
			{#each CHOICES as c (c.id)}
				<label class:chosen={choice === c.id}>
					<input
						type="radio"
						name="{uid}-kind"
						value={c.id}
						bind:group={choice}
						aria-describedby="{uid}-{c.id}"
					/>
					<span class="name">{c.name}</span>
					{#if choice === c.id}<span class="says" id="{uid}-{c.id}">{c.says}</span>{/if}
				</label>
			{/each}
		</fieldset>
		{#if choice === 'markdown'}
			<Checkbox label="Earlier versions too" bind:checked={history} />
		{:else}
			<p>Comments, versions and what drawings are made of are only in the Markdown.</p>
		{/if}
		{#if !what.subnotebookId && !what.noteIds}
			<p>What others have in their Unfiled, and subnotebooks you can't see, are not in it.</p>
		{/if}
		<p><HelpLink topic="import-and-export">About exports</HelpLink></p>
	{/if}
	{#if error}<p class="error" role="alert">{error}</p>{/if}
	{#snippet foot()}
		{#if !working}<Button type="submit" variant="primary">Export</Button>{/if}
		<Button onclick={close}>Cancel</Button>
	{/snippet}
</ExchangeDialog>

<style>
	fieldset {
		display: grid;
		gap: var(--space-1);
		margin: 0;
		padding: 0;
		border: none;
	}
	label {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr);
		gap: 2px var(--space-3);
		align-items: center;
		min-height: max(var(--tap-min), 34px);
		padding: var(--space-2) var(--space-3);
		border: var(--border-width) solid transparent;
		border-radius: var(--radius-md);
		cursor: pointer;
	}
	label:hover {
		background: var(--surface-2);
	}
	.chosen {
		border-color: var(--border);
		background: var(--surface-1);
	}
	input {
		margin: 0;
		accent-color: var(--accent);
	}
	.name {
		font-weight: 550;
	}
	.says {
		grid-column: 2;
		color: var(--text-secondary);
		font-size: var(--text-sm);
		line-height: 1.45;
	}
	.error {
		color: var(--danger) !important;
	}
</style>
