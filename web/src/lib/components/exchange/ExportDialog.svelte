<script lang="ts">
	// Exports a project's book: which format, how much of it, and how it is set.
	// The file is made on this device, so it works with no connection. An EPUB
	// shows as a reader would show it before it is saved.
	import { onDestroy, onMount, untrack } from 'svelte';
	import DownloadIcon from '@lucide/svelte/icons/download';
	import { announce } from '../../announce.svelte';
	import type { Book } from '../../book/types';
	import type { BookFileResult } from '../../bookfile/writeBook';
	import type { ExportResult } from '../../export/job';
	import type { ExportFormat } from '../../export';
	import { fileSize } from '../../fileSize';
	import { engine } from '../../sync/engine.svelte';
	import Button from '../Button.svelte';
	import Checkbox from '../Checkbox.svelte';
	import TextInput from '../TextInput.svelte';
	import {
		FORMATS,
		FORMAT_HINTS,
		FORMAT_NAMES,
		keepChoices,
		lastChoices,
		optionsFor,
		type Choices
	} from './choices';
	import { download, later } from './download';
	import EpubPreview from './EpubPreview.svelte';
	import ExchangeDialog from './ExchangeDialog.svelte';
	import MoreOptions from './MoreOptions.svelte';
	import NoticeList from './NoticeList.svelte';
	import Progress from './Progress.svelte';
	import { choosable, choose, countWords } from './sectionChoice';
	import SectionPicker from './SectionPicker.svelte';
	import Select from './Select.svelte';

	interface Props {
		ws: string;
		projectId: string;
		/** Chosen as it opens, each with everything in it; the whole book when not given. */
		sections?: string[];
		onclose: () => void;
	}
	let { ws, projectId, sections, onclose }: Props = $props();
	const uid = $props.id();

	// Read once, as it opens: what syncs meanwhile is in the next export.
	const replica = engine.replica(untrack(() => ws));
	const project = replica?.anyProject(untrack(() => projectId));
	const rows = replica?.sections(untrack(() => projectId)) ?? [];
	const open = choosable(rows);

	function starting(): Choices {
		const last = lastChoices(projectId);
		const there = new Set(open.map((r) => r.id));
		let chosen: Set<string> = new Set(last.sections.filter((id) => there.has(id)));
		if (sections) {
			chosen = new Set();
			for (const id of sections) if (there.has(id)) chosen = choose(open, chosen, id, true);
		}
		return {
			...last,
			whole: sections ? false : last.whole || !chosen.size,
			sections: [...chosen],
			name: last.name || (project?.authorName ?? '')
		};
	}
	const choices = $state(untrack(starting));
	const chosen = $derived(new Set(choices.sections));
	const everything = $derived(choices.format === 'preston');
	const nothing = $derived(!everything && (!open.length || (!choices.whole && !chosen.size)));

	let book = $state.raw<Book | null>(null);
	let opened = $state(0);
	let error = $state('');
	let working = $state<{ value: number } | null>(null);
	let done = $state.raw<ExportResult | BookFileResult | null>(null);
	const sizeOf = (r: ExportResult | BookFileResult) => ('file' in r ? r.file.size : r.bytes.length);
	/** A book file is on the device's disk until it is let go. */
	const letGo = () => done && 'drop' in done && later(done.drop);
	const closed = new AbortController();
	let job: AbortController | null = null;
	onDestroy(() => {
		closed.abort();
		job?.abort();
		letGo();
	});

	const message = (err: unknown, otherwise: string) =>
		err instanceof Error && err.message ? err.message : otherwise;

	onMount(async () => {
		try {
			const { bookOfProject } = await import('./projectBook');
			book = await bookOfProject(ws, projectId, {
				signal: closed.signal,
				onProgress: (f) => (opened = f)
			});
		} catch (err) {
			if (!closed.signal.aborted) error = message(err, 'The book could not be read.');
		}
	});

	const makeAll = async (signal: AbortSignal, onProgress: (f: number) => void) => {
		const { writeBookFile } = await import('../../bookfile/writeBook');
		return writeBookFile(ws, { projectId }, { signal, onProgress });
	};
	const make = async (signal: AbortSignal, onProgress?: (f: number) => void) => {
		const { runExport } = await import('../../export/run');
		signal.throwIfAborted();
		const format = choices.format as ExportFormat;
		return runExport(
			book!,
			format,
			optionsFor(format, $state.snapshot(choices) as Choices, { signal, onProgress })
		);
	};

	// The preview is the file itself, made again a moment after a choice changes.
	const WAIT = 350;
	const wanted = $derived(
		choices.format === 'epub' ? JSON.stringify(optionsFor('epub', choices)) : ''
	);
	let preview = $state.raw<{ key: string; result: ExportResult } | null>(null);
	let previewError = $state('');
	$effect(() => {
		const key = wanted;
		if (!book || !key || nothing || working || done || untrack(() => preview?.key) === key) return;
		const stop = new AbortController();
		const timer = setTimeout(async () => {
			try {
				const result = await make(stop.signal);
				preview = { key, result };
				previewError = '';
			} catch (err) {
				if (!stop.signal.aborted) previewError = message(err, 'The preview could not be made.');
			}
		}, WAIT);
		return () => {
			clearTimeout(timer);
			stop.abort();
		};
	});

	async function start() {
		if ((!book && !everything) || nothing || working) return;
		if (done) return download(done);
		error = '';
		keepChoices(projectId, $state.snapshot(choices) as Choices);
		const mine = (job = new AbortController());
		working = { value: 0 };
		try {
			const ready = preview?.key === wanted && wanted ? preview.result : null;
			const progress = (f: number) => (working = { value: f });
			const result = ready ?? (await (everything ? makeAll : make)(mine.signal, progress));
			done = result;
			// With nothing to read first, there is nothing to wait for.
			if (!result.notices.length) download(result);
			announce(result.notices.length ? 'The file is ready.' : 'The file was downloaded.');
		} catch (err) {
			if (!mine.signal.aborted) error = message(err, 'The export could not be finished.');
		} finally {
			working = null;
		}
	}
	function stop() {
		job?.abort();
		announce('Export canceled');
	}

	const numbered = $derived(choices.numbers !== 'none');
	const PAGES = [
		{ value: 'auto' as const, name: 'By the book’s language' },
		{ value: 'letter' as const, name: 'US Letter' },
		{ value: 'a4' as const, name: 'A4' }
	];
</script>

{#snippet side()}
	{#if choices.format === 'epub'}
		{#if previewError && !nothing}
			<p class="none" role="alert">{previewError}</p>
		{:else}
			<EpubPreview
				bytes={nothing ? null : (preview?.result.bytes ?? null)}
				busy={!nothing && !error && preview?.key !== wanted}
			/>
		{/if}
	{:else}
		<p class="none">Only EPUB has a preview.</p>
	{/if}
{/snippet}

<ExchangeDialog
	title="Export {project?.name || 'project'}"
	{onclose}
	onsubmit={() => void start()}
	{side}
	switched={['Options', 'Preview']}
	step={done ? 'done' : working ? 'working' : 'choose'}
>
	{#if done}
		<div class="done">
			<p class="file"><strong>{done.name}</strong> <span>{fileSize(sizeOf(done))}</span></p>
			<p>{done.notices.length ? 'The file is ready.' : 'The file was downloaded.'}</p>
		</div>
		<NoticeList notices={done.notices} title="Left out or changed" />
	{:else if working}
		<Progress label="Making the file…" value={working.value} />
	{:else}
		<fieldset class="formats">
			<legend>Format</legend>
			{#each FORMATS as f (f)}
				<label class:on={choices.format === f}>
					<input type="radio" name="{uid}-format" value={f} bind:group={choices.format} />
					<span>{FORMAT_NAMES[f]}<small>{FORMAT_HINTS[f]}</small></span>
				</label>
			{/each}
		</fieldset>

		{#if everything}
			<p>
				The whole manuscript in one file, with its pictures and the project’s files. The compendium
				and notes are left out. It opens in Preston as a new writing project. Without Preston, it is
				a zip of Markdown files.
			</p>
		{:else}
			<div class="group">
				<Select
					label="Include"
					bind:value={
						() => (choices.whole ? 'whole' : 'some'), (v) => (choices.whole = v === 'whole')
					}
					options={[
						{ value: 'whole', name: `Whole book, ${countWords(open)}` },
						{
							value: 'some',
							name: choices.whole
								? 'Chosen sections'
								: `Chosen sections, ${countWords(open.filter((r) => chosen.has(r.id)))}`
						}
					]}
				/>
				{#if !choices.whole}
					<SectionPicker
						{rows}
						{chosen}
						language={project?.language}
						onchange={(c) => (choices.sections = [...c])}
					/>
				{/if}
				{#if choices.format === 'manuscript'}
					<Checkbox label="Front and back matter" bind:checked={choices.manuscriptMatter} />
				{:else}
					<Checkbox label="Front and back matter" bind:checked={choices.matter} />
					{#if book?.cover && choices.format !== 'text'}
						<Checkbox label="Cover" bind:checked={choices.cover} />
					{/if}
				{/if}
			</div>

			{#if choices.format === 'manuscript'}
				<div class="group">
					<Select
						label="Length"
						bind:value={choices.form}
						options={[
							{ value: 'novel', name: 'Novel, with a title page' },
							{ value: 'story', name: 'Short story' }
						]}
					/>
					<TextInput
						label="Your name"
						bind:value={choices.name}
						maxlength={200}
						autocomplete="name"
					/>
					<label class="area">
						<span>Contact details</span>
						<textarea
							rows="3"
							maxlength="1000"
							placeholder="Address, phone and email, a line each"
							bind:value={choices.contact}></textarea>
					</label>
					<TextInput
						label="Pen name, if you use one"
						bind:value={choices.penName}
						maxlength={200}
					/>
				</div>
			{:else if choices.format === 'markdown'}
				<Select
					label="Files"
					bind:value={choices.layout}
					options={[
						{ value: 'file', name: 'One file' },
						{ value: 'folder', name: 'A folder with a file for each section' }
					]}
				/>
			{/if}

			<MoreOptions>
				<Select
					label="Chapter numbers"
					bind:value={choices.numbers}
					options={[
						{ value: 'words', name: 'One, Two, Three' },
						{ value: 'digits', name: '1, 2, 3' },
						{ value: 'roman', name: 'I, II, III' },
						{ value: 'none', name: 'None' }
					]}
				/>
				{#if numbered}
					<Checkbox label="“Chapter” before the number" bind:checked={choices.numberWords} />
				{/if}
				<Checkbox label="Chapter and part titles" bind:checked={choices.titles} />
				<Checkbox label="Scene titles" bind:checked={choices.sceneTitles} />
				{#if choices.format === 'manuscript'}
					<TextInput
						label="Last name in the page header"
						bind:value={choices.surname}
						maxlength={100}
					/>
					<TextInput
						label="Title in the page header"
						bind:value={choices.shortTitle}
						maxlength={100}
					/>
					<TextInput label="Last line" bind:value={choices.endMark} maxlength={40} />
				{:else}
					<Checkbox label="Title page" bind:checked={choices.titlePage} />
					<Checkbox label="Table of contents" bind:checked={choices.contents} />
					<TextInput label="Between scenes" bind:value={choices.separator} maxlength={40} />
				{/if}
				{#if choices.format === 'epub' || choices.format === 'docx' || choices.format === 'html'}
					<Select
						label="Paragraphs"
						bind:value={choices.paragraphs}
						options={[
							{ value: 'indented', name: 'Indented' },
							{ value: 'spaced', name: 'With space between' }
						]}
					/>
				{/if}
				{#if choices.format === 'docx' || choices.format === 'manuscript'}
					<Select label="Paper" bind:value={choices.page} options={PAGES} />
				{/if}
				{#if choices.format === 'text'}
					<Checkbox label="Break lines at 72 characters" bind:checked={choices.wrap} />
				{/if}
			</MoreOptions>
		{/if}
		{#if !book && !error && !everything}
			<Progress label="Reading the book…" value={opened} />
		{/if}
	{/if}
	{#if error}<p class="error" role="alert">{error}</p>{/if}

	{#snippet foot()}
		{#if done}
			<Button type="submit" variant="primary"
				><DownloadIcon size={16} />{done!.notices.length ? 'Download' : 'Download again'}</Button
			>
			<Button onclick={() => (letGo(), (done = null))}>Back</Button>
			<Button onclick={onclose}>Close</Button>
		{:else if working}
			<Button onclick={stop}>Cancel</Button>
		{:else}
			<Button type="submit" variant="primary" disabled={(!book && !everything) || nothing}
				><DownloadIcon size={16} />Export {FORMAT_NAMES[choices.format]}</Button
			>
			<Button onclick={onclose}>Cancel</Button>
		{/if}
	{/snippet}
</ExchangeDialog>

<style>
	fieldset {
		min-width: 0;
		margin: 0;
		padding: 0;
		border: none;
	}
	legend {
		padding: 0 0 var(--space-1);
		font-size: var(--text-sm);
		font-weight: 600;
	}
	.formats {
		display: grid;
		gap: 2px;
	}
	.formats label {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: max(var(--tap-min), 44px);
		padding: var(--space-1) var(--space-3);
		border-radius: var(--radius-md);
		cursor: pointer;
	}
	.formats label:hover {
		background: var(--surface-2);
	}
	.formats label.on {
		background: var(--accent-soft);
	}
	.formats span {
		display: grid;
		font-weight: 550;
	}
	small {
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 400;
	}
	.group {
		display: grid;
		justify-items: stretch;
		gap: var(--space-3);
	}
	.area {
		display: grid;
		gap: var(--space-1);
	}
	.area span {
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 600;
	}
	textarea {
		padding: var(--space-2) calc(var(--space-3) - 1px);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--input-radius);
		background: var(--input-bg);
		color: var(--input-text);
		resize: vertical;
	}
	.done {
		display: grid;
		gap: var(--space-1);
	}
	.file strong {
		color: var(--text-primary);
		overflow-wrap: anywhere;
	}
	.none {
		display: grid;
		place-content: center;
		height: 100%;
		margin: 0;
		color: var(--text-secondary);
		font-size: var(--text-sm);
		text-align: center;
	}
	.error {
		color: var(--danger);
	}
</style>
