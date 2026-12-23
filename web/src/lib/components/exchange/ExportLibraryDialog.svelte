<script lang="ts">
	// Exports a whole library as one Preston book file (docs/book-file.md): every
	// project, archived ones too, with the library's own files. It is made on
	// this device, a piece at a time.
	import { onDestroy, untrack } from 'svelte';
	import DownloadIcon from '@lucide/svelte/icons/download';
	import { announce } from '../../announce.svelte';
	import type { BookFileResult } from '../../bookfile/writeBook';
	import { fileSize } from '../../fileSize';
	import { engine } from '../../sync/engine.svelte';
	import Button from '../Button.svelte';
	import { download, later } from './download';
	import ExchangeDialog from './ExchangeDialog.svelte';
	import NoticeList from './NoticeList.svelte';
	import Progress from './Progress.svelte';

	interface Props {
		ws: string;
		/** The library's name, for the file's. */
		name: string;
		onclose: () => void;
	}
	let { ws, name, onclose }: Props = $props();

	const replica = engine.replica(untrack(() => ws));
	const books = (replica?.projects().length ?? 0) + (replica?.archivedProjects().length ?? 0);
	const files = replica?.allFiles().length ?? 0;
	const nothing = !books && !files;
	const counted = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`;

	let working = $state<{ value: number } | null>(null);
	let done = $state.raw<BookFileResult | null>(null);
	let error = $state('');
	let job: AbortController | null = null;
	const letGo = () => done && later(done.drop);
	onDestroy(() => {
		job?.abort();
		letGo();
	});

	async function start() {
		if (nothing || working) return;
		if (done) return download(done);
		const mine = (job = new AbortController());
		error = '';
		working = { value: 0 };
		try {
			const { writeBookFile } = await import('../../bookfile/writeBook');
			const result = await writeBookFile(
				ws,
				{ library: name },
				{ signal: mine.signal, onProgress: (value) => (working = { value }) }
			);
			done = result;
			if (!result.notices.length) download(result);
			announce(result.notices.length ? 'The file is ready.' : 'The file was downloaded.');
		} catch (err) {
			if (!mine.signal.aborted)
				error =
					err instanceof Error && err.message ? err.message : 'The export could not be finished.';
		} finally {
			working = null;
		}
	}
	function stop() {
		job?.abort();
		announce('Export canceled');
	}
</script>

<ExchangeDialog
	title="Export {name}"
	{onclose}
	onsubmit={() => void start()}
	step={done ? 'done' : working ? 'working' : 'choose'}
>
	{#if done}
		<div>
			<p><strong>{done.name}</strong> <span>{fileSize(done.file.size)}</span></p>
			<p>{done.notices.length ? 'The file is ready.' : 'The file was downloaded.'}</p>
		</div>
		<NoticeList notices={done.notices} title="Left out" />
	{:else if working}
		<Progress label="Making the file…" value={working.value} />
	{:else if nothing}
		<p>There is nothing in this library to export.</p>
	{:else}
		<p>
			{counted(books, 'writing project')} and {counted(files, 'file')} in one file, archived projects
			included. Compendiums, notes, the trash and earlier versions are left out.
		</p>
		<p>
			Import the file in Preston, here or on another server, to bring the projects back. Without
			Preston, it is a zip of Markdown files, pictures and files.
		</p>
	{/if}
	{#if error}<p class="error" role="alert">{error}</p>{/if}

	{#snippet foot()}
		{#if done}
			<Button type="submit" variant="primary"
				><DownloadIcon size={16} />{done!.notices.length ? 'Download' : 'Download again'}</Button
			>
			<Button onclick={onclose}>Close</Button>
		{:else if working}
			<Button onclick={stop}>Cancel</Button>
		{:else}
			<Button type="submit" variant="primary" disabled={nothing}
				><DownloadIcon size={16} />Export library</Button
			>
			<Button onclick={onclose}>Cancel</Button>
		{/if}
	{/snippet}
</ExchangeDialog>

<style>
	strong {
		color: var(--text-primary);
		overflow-wrap: anywhere;
	}
	.error {
		color: var(--danger);
	}
</style>
