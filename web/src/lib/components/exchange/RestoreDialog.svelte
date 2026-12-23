<script lang="ts">
	// Restores projects from a Preston book file: says what is in it, lets the
	// person choose among several, and makes each a new project. One undo takes
	// all of it back.
	import { onDestroy, onMount } from 'svelte';
	import { announce } from '../../announce.svelte';
	import type { OpenBookFile } from '../../bookfile/restore';
	import { formatDate } from '../../dates';
	import { toasts } from '../../toasts.svelte';
	import Button from '../Button.svelte';
	import Checkbox from '../Checkbox.svelte';
	import ExchangeDialog from './ExchangeDialog.svelte';
	import NoticeList from './NoticeList.svelte';
	import Progress from './Progress.svelte';

	interface Props {
		ws: string;
		file: Blob;
		onclose: () => void;
		/** Called once they are saved, with the first project made. */
		ondone?: (projectId: string) => void;
	}
	let { ws, file, onclose, ondone }: Props = $props();

	let open = $state.raw<OpenBookFile | null>(null);
	let chosen = $state<Record<string, boolean>>({});
	let withFiles = $state(true);
	let error = $state('');
	let working = $state<{ value: number } | null>(null);
	const closed = new AbortController();
	let job: AbortController | null = null;
	onDestroy(() => {
		closed.abort();
		job?.abort();
	});

	const books = $derived(open?.about.books ?? []);
	const files = $derived(open?.about.files.length ?? 0);
	const picked = $derived(books.filter((b) => chosen[b.id]).map((b) => b.id));
	const some = $derived(picked.length > 0 || (files > 0 && withFiles));
	const missing = $derived(
		open?.about.missing.map((m) => ({
			kind: 'missing' as const,
			where: m.where,
			message: m.why,
			count: 1
		})) ?? []
	);
	const made = $derived.by(() => {
		const at = new Date(open?.about.made ?? '');
		return Number.isNaN(at.getTime()) ? '' : formatDate(at);
	});
	const message = (err: unknown) =>
		err instanceof Error && err.message ? err.message : 'The file could not be opened.';

	onMount(async () => {
		try {
			const { openBookFile } = await import('../../bookfile/restore');
			const read = await openBookFile(file);
			if (closed.signal.aborted) return;
			chosen = Object.fromEntries(read.about.books.map((b) => [b.id, true]));
			open = read;
			announce(`${read.about.books.length} in the file`);
		} catch (err) {
			if (!closed.signal.aborted) error = message(err);
		}
	});

	async function restore() {
		if (!open || !some || working) return;
		const mine = (job = new AbortController());
		working = { value: 0 };
		error = '';
		try {
			const { restoreBookFile } = await import('../../bookfile/restore');
			const saved = await restoreBookFile(
				ws,
				open,
				{ books: picked, files: files > 0 && withFiles },
				{ signal: mine.signal, onProgress: (value) => (working = { value }) }
			);
			const left = saved.notices.filter((n) => n.kind !== 'changed').length;
			const what =
				picked.length === 1
					? books.find((b) => b.id === picked[0])!.name
					: picked.length
						? `${picked.length} projects`
						: 'the files';
			toasts.show(
				`Restored ${what}${left ? `. ${left === 1 ? '1 thing' : `${left} things`} could not be read.` : ''}`,
				{ onundo: () => void saved.undo() }
			);
			onclose();
			if (saved.projectIds.length) ondone?.(saved.projectIds[0]);
		} catch (err) {
			if (!mine.signal.aborted) error = message(err);
		} finally {
			working = null;
		}
	}
</script>

<ExchangeDialog
	title="Restore from {open?.about.name || 'a book file'}"
	{onclose}
	onsubmit={() => void restore()}
	step={working ? 'working' : open ? 'preview' : 'pick'}
>
	{#if working}
		<Progress label="Restoring…" value={working.value} />
	{:else if open}
		<p>
			{#if made}Made {made}.{/if}
			{books.length === 1
				? 'It comes in as a new writing project.'
				: 'Each comes in as a new writing project.'}
			Nothing you have is replaced.
		</p>
		{#if books.length > 1 || files}
			<fieldset>
				<legend>Restore</legend>
				{#each books as b (b.id)}
					<Checkbox label={b.name} bind:checked={chosen[b.id]} />
				{/each}
				{#if files}
					<Checkbox label="Library files ({files})" bind:checked={withFiles} />
				{/if}
			</fieldset>
		{:else}
			<p><strong>{books[0].name}</strong></p>
		{/if}
		<NoticeList notices={missing} title="Not in the file" />
	{:else if !error}
		<p>Reading the file…</p>
	{/if}
	{#if error}<p class="error" role="alert">{error}</p>{/if}

	{#snippet foot()}
		{#if working}
			<Button onclick={() => job?.abort()}>Cancel</Button>
		{:else}
			<Button type="submit" variant="primary" disabled={!some}>Restore</Button>
			<Button onclick={onclose}>Cancel</Button>
		{/if}
	{/snippet}
</ExchangeDialog>

<style>
	fieldset {
		display: grid;
		gap: var(--space-1);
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
	strong {
		color: var(--text-primary);
		overflow-wrap: anywhere;
	}
	.error {
		color: var(--danger);
	}
</style>
