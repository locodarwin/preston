<script lang="ts">
	import { untrack, type Component } from 'svelte';
	import FileIcon from '@lucide/svelte/icons/file';
	import FileText from '@lucide/svelte/icons/file-text';
	import Folder from '@lucide/svelte/icons/folder';
	import LayoutTemplate from '@lucide/svelte/icons/layout-template';
	import Notebook from '@lucide/svelte/icons/notebook';
	import { api, call, messageOf, type Schemas } from '#lib/api/client.js';
	import Button from '#lib/components/Button.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import { shownName } from '#lib/noteName.js';
	import { UNFILED } from '#lib/notes.js';
	import { roleIn } from '#lib/subnotebookRole.js';
	import { isAtLeast } from '#lib/roles.js';
	import { session } from '#lib/session.svelte.js';
	import { restore } from '#lib/sync/data.js';
	import { engine } from '#lib/sync/engine.svelte.js';
	import { relative } from '#lib/time.js';
	import { toasts } from '#lib/toasts.svelte.js';
	import { deletedWhen } from '#lib/trash.js';

	type Row = Schemas['SyncRow'];
	/** What each kind of thing is in, which would bring it back with it. */
	const PARENT: Record<string, (f: Row['fields']) => unknown> = {
		note: (f) => f.parent_id ?? f.subnotebook_id,
		folder: (f) => f.parent_id ?? f.subnotebook_id,
		file: (f) => f.folder_id ?? f.subnotebook_id
	};
	const ICONS: Record<string, Component<{ size?: number }>> = {
		subnotebook: Notebook,
		note: FileText,
		folder: Folder,
		file: FileIcon,
		note_template: LayoutTemplate
	};
	const KINDS: Record<string, string> = {
		subnotebook: 'Subnotebook',
		note: 'Note',
		folder: 'Folder',
		file: 'File',
		note_template: 'Template'
	};

	const ws = $derived(session.notebook?.id ?? '');
	let items = $state<Row[] | null>(null);
	let error = $state('');

	async function load() {
		try {
			// Send this device's own deletes first, or they would be missing.
			await engine.flush();
			items = await call(
				api.GET('/notebooks/{notebookId}/trash', { params: { path: { notebookId: ws } } })
			);
		} catch (err) {
			error = messageOf(err);
		}
	}

	$effect(() => {
		// Only the notebook starts a load; what load reads must not.
		if (ws) untrack(() => void load());
	});

	// What was deleted with the note, folder or subnotebook it is in comes back
	// with that one, so only the one that was deleted is listed.
	const shown = $derived(
		(items ?? []).filter((r) => {
			const up = PARENT[r.entity]?.(r.fields);
			return !(items ?? []).some((p) => p.id === up && p.fields.deleted_at === r.fields.deleted_at);
		})
	);
	const nameOf = (row: Row) =>
		row.entity === 'note'
			? shownName({
					title: String(row.fields.title ?? ''),
					body: String(row.fields.body ?? ''),
					day: typeof row.fields.day === 'string' ? row.fields.day : null
				})
			: String(row.fields.name ?? '').trim() || 'Untitled';
	/** What it is, and for something in a subnotebook, which one. */
	function whatIs(row: Row): string {
		const kind = KINDS[row.entity] ?? 'Item';
		const id = row.fields.subnotebook_id;
		if (typeof id !== 'string') return row.entity === 'note' ? `${kind} in ${UNFILED}` : kind;
		const subnotebook =
			engine.replica(ws)?.anySubnotebook(id)?.name ?? items?.find((r) => r.id === id)?.fields.name;
		return subnotebook ? `${kind} in ${String(subnotebook)}` : kind;
	}
	/** Whether to offer it back: not to one who may only read there. The server decides. */
	function mayRestore(row: Row): boolean {
		const id = row.entity === 'subnotebook' ? row.id : row.fields.subnotebook_id;
		if (typeof id !== 'string') return true;
		const role = roleIn(ws, id);
		return role === null || isAtLeast(role, row.entity === 'subnotebook' ? 'owner' : 'editor');
	}

	async function bringBack(row: Row) {
		// The device holds what was deleted, so what was in it and what it was
		// in come back with it.
		const replica = engine.replica(ws);
		if (row.entity === 'subnotebook' || row.entity in PARENT) {
			for (const r of items ?? [])
				if (r.entity === 'subnotebook' || r.entity in PARENT)
					replica?.remote(r.entity, r.id, r.fields, r.clocks);
			if (row.entity === 'subnotebook')
				await (await import('#lib/sync/restoreSubnotebook.js')).restoreSubnotebook(ws, row.id);
			else if (row.entity === 'note')
				await (await import('#lib/sync/notes.js')).restoreNote(ws, row.id);
			else
				await (
					await import('#lib/sync/files.js')
				).restoreItem(ws, { kind: row.entity === 'folder' ? 'folder' : 'file', id: row.id });
			items =
				items?.filter((r) => {
					const now = replica?.get(r.entity, r.id);
					return !now || now.values.deleted_at != null;
				}) ?? null;
		} else {
			await restore(ws, row);
			items = items?.filter((r) => r.id !== row.id) ?? null;
		}
		toasts.show(`Restored ${nameOf(row)}`);
	}
	const HINT = 'Deleted subnotebooks, notes and files stay here for 30 days';
</script>

<svelte:head><title>Trash · Preston</title></svelte:head>

<header class="page"><h1>Trash</h1></header>
{#if error}
	<EmptyState title="The trash needs a connection" hint={error} />
{:else if items === null}
	<p class="loading">Loading…</p>
{:else if items.length === 0}
	<EmptyState title="The trash is empty" hint={`${HINT}.`} />
{:else}
	<p class="hint">{HINT}, then are gone for good.</p>
	<ul aria-label="Deleted items">
		{#each shown as row (row.id)}
			{@const Icon = ICONS[row.entity] ?? FileIcon}
			<li>
				<Icon size={16} />
				<span class="name">{nameOf(row)}</span>
				<span class="when"
					>{whatIs(row)}, deleted {relative(
						deletedWhen(row.fields.deleted_at, row.trashedAt)
					)}</span
				>
				<span class="acts">
					{#if mayRestore(row)}
						<Button title="Bring this back from the trash" size="sm" onclick={() => bringBack(row)}
							>Restore<span class="visually-hidden">: {nameOf(row)}</span></Button
						>
					{/if}
				</span>
			</li>
		{/each}
	</ul>
{/if}

<style>
	.hint,
	.loading {
		padding: var(--space-3) var(--space-5);
		font-size: var(--text-sm);
		color: var(--text-secondary);
	}
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: var(--row-height);
		padding: var(--pad-y) var(--pad-x) calc(var(--pad-y) + 1px - var(--border-width));
		border-bottom: var(--border-width) solid var(--border);
		color: var(--text-secondary);
	}
	.name {
		flex: 1;
		min-width: 0;
		color: var(--text-primary);
	}
	.when {
		font-size: var(--text-xs);
	}
	.acts {
		display: flex;
		flex: none;
		gap: var(--space-2);
	}
	/* A phone's list: the icon, the name over when it was deleted, Restore. */
	@media (max-width: 720px) {
		.hint,
		.loading {
			padding-inline: var(--space-4);
		}
		li {
			display: grid;
			grid-template-columns: auto minmax(0, 1fr) auto;
			column-gap: var(--space-4);
			min-height: 64px;
			padding: var(--space-2) var(--space-4);
			border-bottom-color: var(--row-divider);
		}
		li > :global(svg) {
			grid-row: 1 / span 2;
		}
		.name {
			overflow: hidden;
			font-size: var(--text-lg);
			text-overflow: ellipsis;
			white-space: nowrap;
		}
		.when {
			grid-column: 2;
			font-size: var(--text-sm);
		}
		.acts {
			flex-direction: column;
			grid-column: 3;
			grid-row: 1 / span 2;
		}
	}
</style>
