<script lang="ts">
	// Imports into a notebook: an export of Preston's, or files and exports of other apps, which
	// are made into one here first. Shows what would be made, and makes it, all of it or nothing.
	// One undo takes it back.
	import { onDestroy } from 'svelte';
	import { announce } from '../../announce.svelte';
	import { api, call, messageOf } from '../../api/client';
	import type { PickedFile } from '../../import/run';
	import type { Notice } from '../../import/types';
	import { mayEdit } from '../../subnotebookRole';
	import { engine } from '../../sync/engine.svelte';
	import {
		dropImport,
		lookAt,
		makeImport,
		sendImport,
		undoImport,
		type ImportLook
	} from '../../sync/exchange';
	import { toasts } from '../../toasts.svelte';
	import { ui } from '../../ui.svelte';
	import Button from '../Button.svelte';
	import Checkbox from '../Checkbox.svelte';
	import HelpLink from '../help/HelpLink.svelte';
	import ExchangeDialog from './ExchangeDialog.svelte';
	import FileDrop from './FileDrop.svelte';
	import { lookSummary } from './look';
	import LookTree from './LookTree.svelte';
	import NoticeList from './NoticeList.svelte';
	import Progress from './Progress.svelte';

	const { ws, name, subnotebookId = '' } = ui.importing;
	const uid = $props.id();
	const close = () => ui.overlay === 'import' && ui.close();

	let into = $state(subnotebookId);
	let update = $state(false);
	let error = $state('');
	/** What was sent and not imported yet, and what importing it would make. */
	interface Sent {
		id: string;
		look: ImportLook;
		/** Where it came from, and what was left behind on the way, when it is no export of Preston's. */
		foreign: { app: string; notices: Notice[] } | null;
	}
	type At =
		| { is: 'choosing' }
		| { is: 'reading'; label: string; value: number }
		| { is: 'looked at' | 'looking again' | 'importing'; sent: Sent };
	let at = $state.raw<At>({ is: 'choosing' });
	const sent = $derived('sent' in at ? at.sent : null);
	const foreign = $derived(sent?.foreign);
	const working = $derived(
		at.is === 'reading' ? at : at.is === 'importing' ? { label: 'Importing…', value: 1 } : null
	);
	const isLooking = $derived(at.is === 'looking again');
	let job: AbortController | undefined;
	onDestroy(() => {
		job?.abort();
		if (sent) dropImport(ws, sent.id);
	});

	/** Where it can go. A notebook that is not open here is asked for on the server. */
	let places = $state.raw<{ id: string; name: string }[]>(
		(engine.replica(ws)?.subnotebooks() ?? []).filter((s) => mayEdit(ws, s.id) && !s.archivedAt)
	);
	if (!engine.replica(ws))
		void call(
			api.GET('/notebooks/{notebookId}/subnotebooks', {
				params: { path: { notebookId: ws }, query: { limit: 500 } }
			})
		).then(
			(list) => (places = list.items.filter((s) => !s.archived_at)),
			() => {}
		);

	async function pick(files: PickedFile[]) {
		const mine = (job = new AbortController());
		error = '';
		let foreign: Sent['foreign'] = null;
		const reading = (label: string, value: number) => {
			if (mine === job) at = { is: 'reading', label, value };
		};
		reading('Reading the files…', 0);
		try {
			let file = files[0]?.bytes as Blob;
			// The server reads its own export, however large. All else is made into one here.
			if (files.length !== 1 || !(await isOurs(file))) {
				const { convertPicked } = await import('../../import/run');
				const { KINDS } = await import('../../import/kinds');
				const read = await convertPicked(files, {
					signal: mine.signal,
					onProgress: (value) => reading('Reading the files…', value)
				});
				file = read.zip;
				if (read.kind !== 'preston') foreign = { app: KINDS[read.kind], notices: read.notices };
			}
			const made = await sendImport(ws, file, into, {
				signal: mine.signal,
				onProgress: (value) => reading(value < 1 ? 'Sending the file…' : 'Reading it…', value)
			});
			if (mine.signal.aborted) return dropImport(ws, made.id);
			at = { is: 'looked at', sent: { id: made.id, look: made.look, foreign } };
			announce(lookSummary(made.look));
		} catch (err) {
			if (!mine.signal.aborted) error = messageOf(err);
		} finally {
			if (at.is === 'reading') at = { is: 'choosing' };
		}
	}

	/** Whether a file is an export of Preston's, by the names of what is in it. */
	async function isOurs(file: Blob): Promise<boolean> {
		if (!file?.size) return false;
		const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
		if (head[0] !== 0x50 || head[1] !== 0x4b) return false;
		// The list of a zip's files is at its end, each after 46 bytes of its own.
		const end = await file.slice(Math.max(0, file.size - (32 << 20))).arrayBuffer();
		const list = new TextDecoder('latin1').decode(end);
		for (let at = 0; (at = list.indexOf('preston.json', at) + 1);) {
			const from = list.lastIndexOf('PK\x01\x02', at);
			if (from >= 0 && /^(?:[^/]{1,200}\/)?$/.test(list.slice(from + 46, at - 1))) return true;
		}
		return false;
	}

	/** Looks again, for another place or way. */
	async function look() {
		if (at.is !== 'looked at' && at.is !== 'looking again') return;
		const { sent } = at;
		// Only the last look asked for counts, and none once they went back.
		const mine: At = (at = { is: 'looking again', sent });
		error = '';
		try {
			const look = await lookAt(ws, sent.id, { subnotebook: into, update });
			if (at !== mine) return;
			at = { is: 'looked at', sent: { ...sent, look } };
			announce(lookSummary(look));
		} catch (err) {
			if (at !== mine) return;
			at = { is: 'looked at', sent };
			error = messageOf(err);
		}
	}

	async function save() {
		if (at.is !== 'looked at') return;
		const { sent } = at;
		const { id, look } = sent;
		at = { is: 'importing', sent };
		error = '';
		try {
			const made = await makeImport(ws, id, { subnotebook: into, update });
			at = { is: 'choosing' };
			const n = `${made.notes.toLocaleString('en-US')} ${made.notes === 1 ? 'note' : 'notes'}`;
			toasts.show(`Imported ${look.name}: ${n}`, {
				sticky: true,
				closable: true,
				onundo: () =>
					void undoImport(ws, id).then(
						() => toasts.show('The import is undone'),
						(err) => toasts.error(messageOf(err))
					)
			});
			close();
		} catch (err) {
			error = messageOf(err);
			if (at.is === 'importing') at = { is: 'looked at', sent };
		}
	}

	function back() {
		if (sent) dropImport(ws, sent.id);
		at = { is: 'choosing' };
		update = false;
		error = '';
	}
	const nothing = $derived(
		!!sent && !sent.look.changed && !sent.look.beside && !Object.values(sent.look.new).some(Boolean)
	);
</script>

{#snippet side()}
	<section class="result" aria-labelledby="{uid}-made" aria-busy={isLooking}>
		<h3 id="{uid}-made">What will be made</h3>
		<p class="summary">{lookSummary(sent!.look)}</p>
		<!-- It scrolls, so the keyboard must reach it. -->
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div class="tree" tabindex="0" role="group" aria-label="Notes">
			<LookTree look={sent!.look} />
		</div>
	</section>
{/snippet}

<ExchangeDialog
	title="Import into {name}"
	onclose={close}
	onsubmit={() => void save()}
	side={sent && !working ? side : undefined}
	step={working ? 'working' : sent ? 'preview' : 'pick'}
>
	{#if working}
		<Progress label={working.label} value={working.value} />
	{:else if !sent}
		<FileDrop hint="Drop files or a folder here." onpick={(f) => void pick(f)} />
		<p>
			An export from Preston, Obsidian, Evernote, Google Keep, Notion, Joplin, DokuWiki, Mila or
			Daphne, or Markdown, text, HTML and Word files. You see what will be made before anything is.
		</p>
		<p><HelpLink topic="import-and-export">About imports</HelpLink></p>
	{:else}
		<p>
			{#if foreign}
				{sent.look.name}, from {foreign.app}.
			{:else}
				{sent.look.name}, exported {sent.look.by ? `by ${sent.look.by} ` : ''}on
				{new Date(sent.look.made).toLocaleDateString('en-US', { dateStyle: 'medium' })}.
			{/if}
		</p>
		<label class="field">
			<span>Goes into</span>
			<select bind:value={into} onchange={() => void look()}>
				<option value="">The notebook itself</option>
				{#each places as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
			</select>
		</label>
		{#if !into}
			<p>Subnotebooks come beside those that are there. Notes in none come to your Unfiled.</p>
		{/if}
		{#if sent.look.known}
			<Checkbox label="Update what is there" bind:checked={update} onchange={() => void look()} />
			<p>
				Some of these notes are here already. Updating changes them where the export is newer, and
				keeps what was written here since. Otherwise a second copy of everything is made.
			</p>
		{/if}
		<NoticeList
			notices={[
				...(foreign?.notices ?? []),
				...sent.look.notices.map((message) => ({
					kind: 'left-out' as const,
					where: '',
					message,
					count: 1
				}))
			]}
		/>
	{/if}
	{#if error}<p class="error" role="alert">{error}</p>{/if}

	{#snippet foot()}
		{#if working}
			{#if !sent}<Button onclick={() => job?.abort()}>Cancel</Button>{/if}
		{:else if sent}
			<Button type="submit" variant="primary" disabled={isLooking || nothing}>Import</Button>
			<Button onclick={back}>Back</Button>
			<Button onclick={close}>Cancel</Button>
		{:else}
			<Button onclick={close}>Cancel</Button>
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
	.field {
		display: grid;
		gap: var(--space-1);
	}
	.field span {
		font-size: var(--text-sm);
		font-weight: 550;
	}
	select {
		width: 100%;
		min-height: max(var(--tap-min), 34px);
		padding: 0 var(--space-3);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--radius-md);
		background: var(--input-bg);
		color: var(--input-text);
	}
	.error {
		color: var(--danger) !important;
	}
</style>
