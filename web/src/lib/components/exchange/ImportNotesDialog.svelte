<script lang="ts">
	// Imports notes from a DokuWiki, or from Markdown and text files: shows the notes and what is linked to but not written yet,
	// then hands them to the target (notesTarget.ts), which keeps them.
	import { onDestroy } from 'svelte';
	import { announce } from '../../announce.svelte';
	import type { DetailedNotes } from '../../import/details';
	import { runImport, type PickedFile } from '../../import/run';
	import { toasts } from '../../toasts.svelte';
	import Button from '../Button.svelte';
	import Checkbox from '../Checkbox.svelte';
	import ExchangeDialog from './ExchangeDialog.svelte';
	import FileDrop from './FileDrop.svelte';
	import NoticeList from './NoticeList.svelte';
	import { notesSummary, noteTree } from './noteTree';
	import NoteTree from './NoteTree.svelte';
	import type { NotesTarget } from './notesTarget';
	import Progress from './Progress.svelte';

	interface Props {
		target: NotesTarget;
		onclose: () => void;
		/** Called once the notes are saved. */
		ondone?: () => void;
	}
	let { target, onclose, ondone }: Props = $props();

	const run = runImport();
	let job: AbortController | null = null;
	onDestroy(() => {
		job?.abort();
		run.close();
	});

	let working = $state<{ label: string; value: number } | null>(null);
	let error = $state('');
	let notes = $state.raw<DetailedNotes | null>(null);
	let wiki = $state(false);
	let helpPages = $state(false);
	const tree = $derived(notes ? noteTree(notes) : []);

	/** Runs a long job that Cancel stops. */
	async function during(label: string, work: (signal: AbortSignal) => Promise<void>) {
		const mine = (job = new AbortController());
		working = { label, value: 0 };
		error = '';
		try {
			await work(mine.signal);
		} catch (err) {
			if (!mine.signal.aborted)
				error =
					err instanceof Error && err.message ? err.message : 'The import could not be finished.';
		} finally {
			working = null;
		}
	}
	const onProgress = (value: number) => {
		if (working) working = { ...working, value };
	};
	async function read(signal: AbortSignal) {
		const found = await run.readNotes({ helpPages, signal, onProgress });
		signal.throwIfAborted();
		notes = found;
		announce(notesSummary(found));
	}
	const pick = (files: PickedFile[]) =>
		during('Reading the files…', async (signal) => {
			wiki = (await run.open(files)) === 'dokuwiki';
			await read(signal);
		});

	async function save() {
		const all = notes;
		if (!all?.notes.length || working) return;
		await during('Saving…', async (signal) => {
			const saved = await target.save(all, { signal, onProgress });
			const n = all.notes.length;
			const left = saved.notices.reduce((sum, x) => sum + x.count, 0);
			toasts.show(
				`Imported ${n.toLocaleString('en-US')} ${n === 1 ? 'note' : 'notes'} into ${target.name}${left ? `. ${left} ${left === 1 ? 'thing was' : 'things were'} left out.` : ''}`,
				{ onundo: () => void saved.undo() }
			);
			onclose();
			ondone?.();
		});
	}
</script>

{#snippet side()}
	<section class="result" aria-labelledby="import-notes">
		<h3 id="import-notes">What will be made</h3>
		<p class="summary">{notesSummary(notes!)}</p>
		<!-- It scrolls, so the keyboard must reach it. -->
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div class="tree" tabindex="0" role="group" aria-label="Notes"><NoteTree rows={tree} /></div>
	</section>
{/snippet}

<ExchangeDialog
	title="Import into {target.name}"
	{onclose}
	onsubmit={() => void save()}
	side={notes && !working ? side : undefined}
	step={working ? 'working' : notes ? 'preview' : 'pick'}
>
	{#if working}
		<Progress label={working.label} value={working.value} />
	{:else if !notes}
		<FileDrop
			hint="Drop a DokuWiki’s data folder, Markdown or text files, or a zip here."
			accept=".md,.markdown,.mdown,.mkd,.mdx,.txt,.text,.zip"
			onpick={(files) => void pick(files)}
		/>
	{:else}
		{#if wiki}
			<Checkbox
				label="DokuWiki’s own help pages"
				bind:checked={helpPages}
				onchange={() => void during('Reading the files…', read)}
			/>
		{/if}
		{#if notes.planned.length}
			<details>
				<summary>Planned notes ({notes.planned.length.toLocaleString('en-US')})</summary>
				<p>Linked to, and not written yet. Their links stay.</p>
				<ul>
					{#each notes.planned as path (path)}<li>{path}</li>{/each}
				</ul>
			</details>
		{/if}
		<NoticeList notices={notes.notices} title="Left out or changed" />
		{#if !notes.planned.length && !notes.notices.length}<p>Everything can be imported.</p>{/if}
	{/if}
	{#if error}<p class="error" role="alert">{error}</p>{/if}

	{#snippet foot()}
		{#if working}
			<Button onclick={() => job?.abort()}>Cancel</Button>
		{:else if notes}
			<Button type="submit" variant="primary" disabled={!notes.notes.length}>Import</Button>
			<Button onclick={() => ((notes = null), (error = ''))}>Back</Button>
			<Button onclick={onclose}>Cancel</Button>
		{:else}
			<Button onclick={onclose}>Cancel</Button>
		{/if}
	{/snippet}
</ExchangeDialog>

<style>
	.result {
		display: grid;
		grid-template-rows: auto auto minmax(0, 1fr);
		gap: var(--space-2);
		height: 100%;
	}
	h3 {
		margin: 0;
		font-size: var(--text-md);
	}
	.summary {
		margin: 0;
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	.tree {
		min-height: 0;
		overflow-y: auto;
	}
	details {
		font-size: var(--text-sm);
	}
	summary {
		min-height: max(var(--tap-min), 28px);
		font-weight: 600;
		cursor: pointer;
	}
	ul {
		max-height: 200px;
		margin: var(--space-2) 0 0;
		padding-left: 1.4em;
		overflow-y: auto;
		overflow-wrap: anywhere;
		color: var(--text-secondary);
	}
	.error {
		color: var(--danger);
	}
</style>
