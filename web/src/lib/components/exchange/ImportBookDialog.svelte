<script lang="ts">
	// Imports a book from a Word file, or Markdown and text files: shows the
	// parts, chapters and scenes it would make, cuts it another way when asked,
	// and saves it as a new project or into one there is. All of it happens on
	// this device, and one undo takes it back.
	import { onDestroy, untrack } from 'svelte';
	import { announce } from '../../announce.svelte';
	import { TYPE_NAMES } from '../../book/names';
	import type { ImportedBook } from '../../book/types';
	import type { SplitChoices } from '../../import';
	import { runImport, type AboutManuscript, type PickedFile } from '../../import/run';
	import { engine } from '../../sync/engine.svelte';
	import { PROJECT_TYPES, type ProjectType } from '../../sync/entities';
	import { toasts } from '../../toasts.svelte';
	import Button from '../Button.svelte';
	import TextInput from '../TextInput.svelte';
	import ExchangeDialog from './ExchangeDialog.svelte';
	import FileDrop from './FileDrop.svelte';
	import NoticeList from './NoticeList.svelte';
	import { outlineOf, type Outline } from './outline';
	import OutlineTree from './OutlineTree.svelte';
	import Progress from './Progress.svelte';
	import RestoreDialog from './RestoreDialog.svelte';
	import Select from './Select.svelte';
	import SplitOptions from './SplitOptions.svelte';

	interface Props {
		ws: string;
		/** Adding to this project is offered first; a new one when not given. */
		projectId?: string;
		/** The series a new project goes in. */
		seriesId?: string | null;
		onclose: () => void;
		/** Called once it is saved, with the project it went into. */
		ondone?: (projectId: string) => void;
	}
	let { ws, projectId, seriesId = null, onclose, ondone }: Props = $props();

	const NEW = '';
	const projects = engine.replica(untrack(() => ws))?.projects() ?? [];

	const run = runImport();
	const closed = new AbortController();
	let job: AbortController | null = null;
	onDestroy(() => {
		closed.abort();
		job?.abort();
		run.close();
	});

	let working = $state<{ label: string; value: number } | null>(null);
	let error = $state('');
	let about = $state.raw<AboutManuscript | null>(null);
	let choices = $state.raw<SplitChoices | null>(null);
	let book = $state.raw<ImportedBook | null>(null);
	let cutting = $state(false);
	/** A Preston book file, which has a dialog of its own. */
	let bookFile = $state.raw<Blob | null>(null);

	let to = $state(untrack(() => (projects.some((p) => p.id === projectId) ? projectId! : NEW)));
	const adding = $derived(projects.find((p) => p.id === to));
	const outline = $derived<Outline | null>(
		book && outlineOf(book.sections, book.files, adding?.language)
	);
	let title = $state('');
	let author = $state('');
	let type = $state<ProjectType>('novel');

	const message = (err: unknown, otherwise: string) =>
		err instanceof Error && err.message ? err.message : otherwise;

	/** Runs a long job that Cancel stops. True when it finished. */
	async function during(label: string, work: (task: AbortController) => Promise<void>) {
		const mine = (job = new AbortController());
		working = { label, value: 0 };
		error = '';
		try {
			await work(mine);
			return !mine.signal.aborted;
		} catch (err) {
			if (!mine.signal.aborted) error = message(err, 'The import could not be finished.');
			return false;
		} finally {
			working = null;
		}
	}
	const progress = (label: string) => (value: number) => {
		if (working) working = { label, value };
	};

	async function pick(files: PickedFile[]) {
		const LABEL = 'Reading the files…';
		const [{ path, bytes }] = files;
		if (files.length === 1 && bytes instanceof Blob && /\.zip$/i.test(path)) {
			const { isBookFile } = await import('../../bookfile/restore');
			if (await isBookFile(bytes)) {
				if (!closed.signal.aborted) bookFile = bytes;
				return;
			}
		}
		await during(LABEL, async ({ signal }) => {
			const kind = await run.open(files);
			if (kind === 'dokuwiki')
				throw new Error('That is a DokuWiki. Its pages can’t be imported as a book.');
			const read = await run.readBook({ signal, onProgress: progress(LABEL) });
			const made = await run.split();
			signal.throwIfAborted();
			about = read;
			choices = read.suggested;
			book = made;
			title = made.title || nameOf(files);
			author = made.author || (projects.findLast((p) => p.authorName)?.authorName ?? '');
			announce(outline!.summary);
		});
	}
	/** What to call a book whose files do not say: the folder's name, or the file's. */
	function nameOf(files: PickedFile[]): string {
		const [first] = files[0].path.split('/');
		return (files.length > 1 && !files[0].path.includes('/') ? '' : first).replace(
			/\.\w{1,8}$/,
			''
		);
	}

	// Only the last of several quick changes is shown.
	let turn = 0;
	async function cut(next: SplitChoices) {
		choices = next;
		const mine = ++turn;
		cutting = true;
		error = '';
		try {
			const made = await run.split(next);
			if (mine !== turn || closed.signal.aborted) return;
			book = made;
			announce(outline!.summary, 400);
		} catch (err) {
			if (mine === turn && !closed.signal.aborted)
				error = message(err, 'The book could not be cut that way.');
		} finally {
			if (mine === turn) cutting = false;
		}
	}

	const ready = $derived(!!book?.sections.length && !cutting && (!!adding || !!title.trim()));

	async function save() {
		if (!ready || working || !book) return;
		const LABEL = 'Saving…';
		const made = book;
		await during(LABEL, async ({ signal }) => {
			const { saveBook } = await import('./saveBook');
			const saved = await saveBook(
				ws,
				made,
				adding
					? { kind: 'add', projectId: adding.id }
					: {
							kind: 'new',
							fields: {
								name: title.trim(),
								type,
								authorName: author.trim(),
								...(seriesId ? { seriesId } : {})
							}
						},
				{ signal, onProgress: progress(LABEL) }
			);
			const left = saved.notices.reduce((n, x) => n + x.count, 0);
			toasts.show(
				`Imported ${adding ? `into ${adding.name}` : title.trim()}${left ? `. ${left === 1 ? '1 picture was' : `${left} pictures were`} left out.` : ''}`,
				{ onundo: () => void saved.undo() }
			);
			onclose();
			ondone?.(saved.projectId);
		});
	}

	function again() {
		turn++;
		about = choices = book = null;
		cutting = false;
		error = '';
	}
</script>

{#snippet side()}
	<section class="result" aria-labelledby="import-result" aria-busy={cutting}>
		<h3 id="import-result">What will be made</h3>
		<p class="summary">{outline!.summary}</p>
		<!-- It scrolls, so the keyboard must reach it. -->
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div class="tree" class:cutting tabindex="0" role="group" aria-label="Sections">
			<OutlineTree rows={outline!.rows} />
		</div>
	</section>
{/snippet}

{#if bookFile}
	<RestoreDialog {ws} file={bookFile} {onclose} {ondone} />
{:else}
	<ExchangeDialog
		title="Import a book"
		{onclose}
		onsubmit={() => void save()}
		side={outline && !working ? side : undefined}
		step={working ? 'working' : outline ? 'preview' : 'pick'}
	>
		{#if working}
			<Progress label={working.label} value={working.value} />
		{:else if !about || !book || !choices}
			<FileDrop
				hint="Drop a Word file, a Preston book file, Markdown or text files, a folder or a zip here."
				accept=".docx,.doc,.md,.markdown,.mdown,.mkd,.mdx,.txt,.text,.zip"
				onpick={(files) => void pick(files)}
			/>
		{:else}
			<div class="group">
				{#if projects.length}
					<Select
						label="Import into"
						bind:value={to}
						options={[
							{ value: NEW, name: 'A new writing project' },
							...projects.map((p) => ({ value: p.id, name: p.name }))
						]}
					/>
				{/if}
				{#if adding}
					<p>The sections go after the ones in {adding.name}, before its last pages.</p>
				{:else}
					<TextInput label="Title" bind:value={title} required maxlength={200} autocomplete="off" />
					<TextInput label="Author" bind:value={author} maxlength={200} autocomplete="off" />
					<Select
						label="Type"
						bind:value={type}
						options={PROJECT_TYPES.map((t) => ({ value: t, name: TYPE_NAMES[t] }))}
					/>
				{/if}
			</div>
			<fieldset class="group">
				<legend>How it is divided</legend>
				<SplitOptions
					found={about.found}
					suggested={about.suggested}
					value={choices}
					onchange={(c) => void cut(c)}
				/>
			</fieldset>
			<NoticeList notices={book.notices} title="Left out or changed" />
		{/if}
		{#if error}<p class="error" role="alert">{error}</p>{/if}

		{#snippet foot()}
			{#if working}
				<Button onclick={() => job?.abort()}>Cancel</Button>
			{:else if outline}
				<Button type="submit" variant="primary" disabled={!ready}>Import</Button>
				<Button onclick={again}>Back</Button>
				<Button onclick={onclose}>Cancel</Button>
			{:else}
				<Button onclick={onclose}>Cancel</Button>
			{/if}
		{/snippet}
	</ExchangeDialog>
{/if}

<style>
	.group {
		display: grid;
		gap: var(--space-3);
		min-width: 0;
		margin: 0;
		padding: 0;
		border: none;
	}
	legend {
		padding: 0 0 var(--space-2);
		font-size: var(--text-sm);
		font-weight: 600;
	}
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
		transition: opacity var(--dur-micro) var(--ease);
	}
	.cutting {
		opacity: 0.6;
	}
	.error {
		color: var(--danger);
	}
</style>
