<script lang="ts">
	// What takes up room in a notebook's files: the largest, those no note uses, and old
	// versions, each to pick from and delete. The files and their sizes are on the device;
	// which of them no note uses the server says, as some notes may be out of sight here.
	import { resolve } from '$app/paths';
	import { SvelteSet } from 'svelte/reactivity';
	import Button from '../components/Button.svelte';
	import EmptyState from '../components/EmptyState.svelte';
	import ConfirmDialog from '../components/files/ConfirmDialog.svelte';
	import FileBadge from '../components/files/FileBadge.svelte';
	import { pathTo } from '../files';
	import { Growing } from '../growing.svelte';
	import { sizeWords } from '../sizes';
	import { engine } from '../sync/engine.svelte';
	import { toasts } from '../toasts.svelte';
	import { askServer } from './asking.svelte';
	import {
		dropFiles,
		dropVersions,
		largestFiles,
		oldVersions,
		sizeOf,
		unusedFiles,
		type Taking
	} from './space';

	let { ws }: { ws: string } = $props();

	const replica = $derived(engine.replica(ws));
	const all = $derived(largestFiles(ws));

	const server = askServer(() => ws);
	const unusedIds = $derived(server.said?.unused_files ?? null);
	const unused = $derived(unusedIds ? unusedFiles(ws, all, unusedIds) : []);
	const old = $derived(oldVersions(all));

	type Kind = 'largest' | 'unused' | 'old';
	const picked: Record<Kind, SvelteSet<string>> = {
		largest: new SvelteSet(),
		unused: new SvelteSet(),
		old: new SvelteSet()
	};
	const growing = {
		largest: new Growing(() => all.length),
		unused: new Growing(() => unused.length),
		old: new Growing(() => old.length)
	};
	const pickedOf = (kind: Kind, list: Taking[]) => list.filter((t) => picked[kind].has(t.file.id));
	function pick(kind: Kind, id: string, on: boolean) {
		if (on) picked[kind].add(id);
		else picked[kind].delete(id);
	}

	const plural = (n: number, one: string) =>
		`${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`;
	const versionsIn = (list: Taking[]) => list.reduce((n, t) => n + t.versions.length, 0);
	const linkedBy = (t: Taking) => replica?.fileLinks(t.file.id).length ?? 0;
	/** Whether a note uses it: one links to it here, or the server says that one does, in its text say. */
	const isUsed = (t: Taking) =>
		linkedBy(t) > 0 || (unusedIds !== null && !unusedIds.includes(t.file.id));
	const usedWords = (t: Taking) => {
		const n = linkedBy(t);
		return n ? `used in ${plural(n, 'note')}` : 'used in a note';
	};

	function whereIs(t: Taking): string {
		const { subnotebookId, folderId } = t.file;
		const top = subnotebookId
			? (replica?.anySubnotebook(subnotebookId)?.name ?? 'A subnotebook')
			: 'Notebook Files';
		const up = replica ? pathTo(folderId, (id) => replica.folder(id)).map((f) => f.name) : [];
		return [top, ...up].join(' › ');
	}
	function about(kind: Kind, t: Taking): string {
		if (kind === 'old') return `${whereIs(t)}, ${plural(t.versions.length, 'old version')}`;
		return isUsed(t) ? `${whereIs(t)}, ${usedWords(t)}` : whereIs(t);
	}

	/** Files that notes use, asked about before they go. */
	let asking = $state.raw<{ kind: Kind; list: Taking[] } | null>(null);
	function drop(kind: Kind, list: Taking[]) {
		if (kind !== 'old' && list.some(isUsed)) asking = { kind, list };
		else void reallyDrop(kind, list);
	}
	async function reallyDrop(kind: Kind, list: Taking[]) {
		asking = null;
		const size = sizeWords(sizeOf(list));
		const { done, undo } = kind === 'old' ? dropVersions(ws, list) : dropFiles(ws, list);
		for (const t of list) picked[kind].delete(t.file.id);
		await done;
		toasts.show(
			kind === 'old'
				? `Deleted ${plural(versionsIn(list), 'old version')}, which frees ${size}`
				: `Moved ${plural(list.length, 'file')} to the trash. ${size} is free once the trash lets go of ${list.length === 1 ? 'it' : 'them'}`,
			{ onundo: () => void undo() }
		);
	}
</script>

{#snippet section(kind: Kind, title: string, hint: string, list: Taking[], none: string)}
	{@const more = growing[kind].more}
	{@const chosen = pickedOf(kind, list)}
	{@const every = list.length > 0 && chosen.length === list.length}
	<section aria-labelledby="space-{kind}">
		<div class="head">
			<h2 id="space-{kind}">{title}</h2>
			{#if list.length}<span class="sum"
					>{plural(list.length, 'file')}, {sizeWords(sizeOf(list))}</span
				>{/if}
		</div>
		<p class="hint">{hint}</p>
		{#if !list.length}
			<p class="none" role="status">{none}</p>
		{:else}
			<div class="acts">
				<Button
					size="sm"
					onclick={() => {
						if (every) picked[kind].clear();
						else for (const t of list) picked[kind].add(t.file.id);
					}}
					>{every ? 'Pick none' : 'Pick all'}<span class="visually-hidden">: {title}</span></Button
				>
				<Button
					size="sm"
					variant="danger"
					disabled={!chosen.length}
					onclick={() => drop(kind, chosen)}
					>{chosen.length
						? kind === 'old'
							? `Delete ${plural(versionsIn(chosen), 'old version')}, ${sizeWords(sizeOf(chosen))}`
							: `Delete ${plural(chosen.length, 'file')}, ${sizeWords(sizeOf(chosen))}`
						: 'Delete'}<span class="visually-hidden">: {title}</span></Button
				>
			</div>
			<ul aria-labelledby="space-{kind}">
				{#each list.slice(0, growing[kind].limit) as t (t.file.id)}
					<li>
						<input
							type="checkbox"
							aria-label={t.file.name}
							checked={picked[kind].has(t.file.id)}
							onchange={(e) => pick(kind, t.file.id, e.currentTarget.checked)}
						/>
						<FileBadge name={t.file.name} mime={t.file.current?.mime} />
						<a class="what" href="{resolve('/(app)/files')}?file={t.file.id}">
							<span class="name">{t.file.name}</span>
							<span class="about">{about(kind, t)}</span>
						</a>
						<span class="size">{sizeWords(t.size)}</span>
					</li>
				{/each}
			</ul>
			<div use:more></div>
		{/if}
	</section>
{/snippet}

{#if replica}
	{#if !all.length}
		<EmptyState
			title="Nothing takes up room"
			hint="There are no files in this notebook that you can delete."
		/>
	{:else}
		{@render section(
			'old',
			'Old versions',
			'Each file keeps its newest version. Deleting the others frees their room at once.',
			old,
			'No file has an old version.'
		)}
		{@render section(
			'unused',
			'Files no note uses',
			'Deleted files go to the trash for 30 days, and take up room until then.',
			unused,
			server.away
				? 'Finding these needs a connection.'
				: unusedIds
					? 'Every file is used in a note.'
					: 'Looking…'
		)}
		{@render section(
			'largest',
			'Largest files',
			'With all their versions, the largest first.',
			all,
			''
		)}
	{/if}
{/if}

{#if asking}
	{@const used = asking.list.filter(isUsed)}
	<ConfirmDialog
		title="Delete what's in use?"
		action="Delete"
		onclose={() => (asking = null)}
		onconfirm={() => asking && void reallyDrop(asking.kind, asking.list)}
	>
		<p>
			{used.length === 1
				? `${used[0]!.file.name} is ${usedWords(used[0]!)}.`
				: `${used.length} of these files are used in notes.`}
		</p>
		<p>
			They'll show the file as deleted. The trash keeps it for 30 days, so you can bring it back.
		</p>
	</ConfirmDialog>
{/if}

<style>
	section {
		max-width: 60rem;
		padding: var(--space-4) var(--space-5);
	}
	.head {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: var(--space-1) var(--space-3);
	}
	h2 {
		margin: 0;
		font-size: var(--text-md);
	}
	.sum,
	.hint,
	.none,
	.about,
	.size {
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	.hint,
	.none {
		margin: var(--space-1) 0 0;
	}
	.acts {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
		margin: var(--space-3) 0;
	}
	ul {
		margin: 0;
		padding: 0;
		border-top: var(--border-width) solid var(--border);
		list-style: none;
	}
	li {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: var(--row-height);
		padding: var(--space-2) 0;
		border-bottom: var(--border-width) solid var(--border);
	}
	li > input {
		flex: none;
	}
	.what {
		display: flex;
		flex: 1;
		flex-direction: column;
		justify-content: center;
		min-width: 0;
	}
	.name {
		overflow: hidden;
		color: var(--text-primary);
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.what:hover .name {
		text-decoration: underline;
	}
	.about {
		font-size: var(--text-xs);
	}
	.size {
		flex: none;
	}
	@media (max-width: 720px) {
		section {
			padding-inline: var(--space-4);
		}
		li {
			min-height: 56px;
		}
	}
</style>
