<script lang="ts">
	import { untrack, type Component } from 'svelte';
	import { KIND_NAMES, sectionName } from '#lib/book/names.js';
	import { under } from '#lib/book/tree.js';
	import type { SectionKind, SectionRole } from '#lib/book/types.js';
	import FileText from '@lucide/svelte/icons/file-text';
	import BookOpen from '@lucide/svelte/icons/book-open';
	import Feather from '@lucide/svelte/icons/feather';
	import Library from '@lucide/svelte/icons/library';
	import FileIcon from '@lucide/svelte/icons/file';
	import Folder from '@lucide/svelte/icons/folder';
	import { api, call, messageOf, type Schemas } from '#lib/api/client.js';
	import Button from '#lib/components/Button.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import { session } from '#lib/session.svelte.js';
	import LayoutTemplate from '@lucide/svelte/icons/layout-template';
	import Lock from '@lucide/svelte/icons/lock';
	import NotebookText from '@lucide/svelte/icons/notebook-text';
	import StickyNote from '@lucide/svelte/icons/sticky-note';
	import { kindName } from '#lib/pages.js';
	import { restore, restoreSection } from '#lib/sync/data.js';
	import { engine } from '#lib/sync/engine.svelte.js';
	import { neededBy, placeById } from '#lib/sync/spaces.js';
	import { canOrganize } from '#lib/roles.js';
	import { relative } from '#lib/time.js';
	import { deletedWhen } from '#lib/trash.js';
	import { toasts } from '#lib/toasts.svelte.js';

	type Row = Schemas['SyncRow'];
	/** What each kind of thing is in, which would bring it back with it. */
	const PARENT: Record<string, (f: Row['fields']) => unknown> = {
		section: (f) => f.parent_id ?? f.project_id,
		page: (f) => f.parent_id ?? f.space_id,
		folder: (f) => f.parent_id ?? f.project_id,
		file: (f) => f.folder_id ?? f.project_id,
		space: (f) => f.project_id,
		draft: (f) => f.project_id
	};
	const ICONS: Record<string, Component<{ size?: number }>> = {
		project: BookOpen,
		series: Library,
		section: Feather,
		page: FileText,
		folder: Folder,
		file: FileIcon,
		space: NotebookText,
		page_template: LayoutTemplate,
		jot: StickyNote,
		draft: Lock
	};
	const KINDS: Record<string, string> = {
		project: 'Project',
		series: 'Series',
		page: 'Page',
		folder: 'Folder',
		file: 'File',
		space: 'Pages',
		page_template: 'Template',
		jot: 'Jot',
		draft: 'Draft'
	};

	const ws = $derived(session.library?.id ?? '');
	let items = $state<Row[] | null>(null);
	let error = $state('');

	async function load() {
		try {
			// Send this device's own deletes first, or they would be missing.
			await engine.flush();
			items = await call(
				api.GET('/libraries/{libraryId}/trash', { params: { path: { libraryId: ws } } })
			);
		} catch (err) {
			error = messageOf(err);
		}
	}

	$effect(() => {
		// Only the library starts a load; what load reads must not.
		if (ws) untrack(() => void load());
	});

	// What was deleted with the section, page or folder it is in comes back
	// with that one, so only the one that was deleted is listed. So do the
	// pictures that went with a section's text.
	const shown = $derived(
		(items ?? []).filter((r) => {
			if (r.entity === 'file' && r.fields.project_id && textOf(r)) return false;
			if (r.entity === 'page' && withSpace(r)) return false;
			const up = PARENT[r.entity]?.(r.fields);
			return !(items ?? []).some((p) => p.id === up && p.fields.deleted_at === r.fields.deleted_at);
		})
	);
	/** Whether a page was deleted out of a bible that was in the trash already: it comes back with that. */
	const withSpace = (page: Row) =>
		(items ?? []).some(
			(s) =>
				s.entity === 'space' &&
				s.id === page.fields.space_id &&
				Date.parse(String(page.fields.deleted_at)) > Date.parse(String(s.fields.deleted_at))
		);
	/** Whether a section of its project was deleted at the same moment as a file. */
	const textOf = (file: Row) =>
		(items ?? []).some(
			(s) =>
				s.entity === 'section' &&
				s.fields.project_id === file.fields.project_id &&
				Date.parse(String(s.fields.deleted_at)) === Date.parse(String(file.fields.deleted_at))
		);
	/** A bible or notes, which mostly have no name of their own. */
	const spaceNameOf = (f: Row['fields']) =>
		String(f.name ?? '').trim() ||
		kindName(f.kind === 'notes' ? 'notes' : 'bible', f.series_id ? 'series' : 'project');
	const nameOf = (row: Row) => {
		if (row.entity === 'space') return spaceNameOf(row.fields);
		if (row.entity === 'jot')
			return (
				String(row.fields.body ?? '')
					.trim()
					.split('\n')[0] || 'Empty jot'
			);
		return row.entity === 'section'
			? sectionName({
					kind: row.fields.kind as SectionKind,
					role: (row.fields.role ?? '') as SectionRole,
					title: String(row.fields.title ?? '')
				})
			: String(row.fields.name ?? row.fields.title ?? '').trim() || 'Untitled';
	};
	/** What it is, and for something in a project, which one. */
	function whatIs(row: Row): string {
		const replica = engine.replica(ws);
		// A page is where its bible or notes are.
		const spaceId = row.entity === 'page' ? String(row.fields.space_id ?? '') : '';
		const f = spaceId
			? (replica?.get('space', replica.homeOf(spaceId))?.values ??
				items?.find((r) => r.id === spaceId)?.fields ??
				{})
			: row.fields;
		const id = f.project_id ?? (spaceId || row.entity === 'space' ? f.series_id : null);
		const project =
			typeof id === 'string'
				? (replica?.project(id)?.name ??
					replica?.series(id)?.name ??
					items?.find((r) => r.id === id)?.fields.name)
				: null;
		const kind =
			row.entity === 'section'
				? KIND_NAMES[row.fields.kind as SectionKind]
				: (KINDS[row.entity] ?? 'Item');
		return project ? `${kind} in ${String(project)}` : kind;
	}

	/**
	 * Why a section stays past its 30 days: one made in it on another device
	 * meanwhile is still in the book, and the server keeps what that is in. And
	 * why a bible does: other books use it.
	 */
	function keptFor(row: Row): string {
		if (row.entity === 'space') {
			const by = heldFor(row)?.by;
			return by ? `. Kept while ${by}` : '';
		}
		if (row.entity !== 'section') return '';
		const live = engine.replica(ws)?.sections(String(row.fields.project_id)) ?? [];
		const trashed = (items ?? [])
			.filter((r) => r.entity === 'section')
			.map((r) => ({ id: r.id, parentId: (r.fields.parent_id as string | null) ?? null }));
		const inBook = new Set(live.map((s) => s.id));
		const those = under([...trashed.filter((s) => !inBook.has(s.id)), ...live], row.id);
		const left = live.filter((s) => those.some((x) => x.id === s.id));
		if (!left.length) return '';
		return left.length === 1
			? `. Kept while "${sectionName(left[0])}" from it is in the book`
			: `. Kept while ${left.length} sections from it are in the book`;
	}

	/** A bible or notes with pages that others use: its pages, and who uses it in words. */
	function heldFor(row: Row): { pages: number; by: string; lose: string } | null {
		const replica = engine.replica(ws);
		if (row.entity !== 'space' || !replica) return null;
		const pages = replica.pageCount(row.id);
		const place = placeById(replica, row.id);
		if (!pages || !place) return null;
		const { books, series } = neededBy(replica, place);
		if (!books && !series) return null;
		const count = (n: number, one: string, many: string) =>
			n ? [n === 1 ? one : `${n} ${many}`] : [];
		const who = [...count(books, 'a book', 'books'), ...count(series, 'a series', 'series')];
		const one = books + series === 1;
		return {
			pages,
			by: `${who.join(' and ')} ${one ? 'uses' : 'use'} it`,
			lose: `${who.join(' and ')} that ${one ? 'uses' : 'use'} it`
		};
	}
	// A bible kept for the books that use it, whose pages are to go all the same.
	let emptying = $state<Row | null>(null);
	const mayEmpty = $derived(!session.library || canOrganize(session.library.role));
	async function empty(row: Row) {
		emptying = null;
		const { emptySpace } = await import('#lib/sync/pages.js');
		const { done, undo } = engine.track(() => emptySpace(ws, row.id));
		await done;
		await load();
		toasts.show(`Deleted the pages of the ${nameOf(row)}`, {
			onundo: () => void undo().then(load)
		});
	}

	async function bringBack(row: Row) {
		if (row.entity === 'project') {
			// What went to the trash at the same moment comes back with it.
			const replica = engine.replica(ws);
			for (const r of items ?? [])
				if (r.entity === 'project' || r.entity === 'space' || r.entity in PARENT)
					replica?.remote(r.entity, r.id, r.fields, r.clocks);
			const { restoreProject } = await import('#lib/sync/restoreProject.js');
			await restoreProject(ws, row.id);
			items =
				items?.filter((r) => {
					const now = replica?.get(r.entity, r.id);
					return !now || now.values.deleted_at != null;
				}) ?? null;
		} else if (row.entity === 'section') {
			// The device holds the deleted sections, so what was in it and what
			// it was in come back with this one, and the pictures with their text.
			const replica = engine.replica(ws);
			for (const r of items ?? [])
				if (r.entity === 'section' || r.entity === 'file')
					replica?.remote(r.entity, r.id, r.fields, r.clocks);
			await restoreSection(ws, row.id);
			items =
				items?.filter((r) =>
					r.entity === 'section'
						? replica?.section(r.id)?.deletedAt
						: r.entity !== 'file' || replica?.file(r.id)?.deletedAt
				) ?? null;
		} else if (row.entity === 'page') {
			// The device holds the deleted pages, so the subpages and the
			// pages above come back with this one.
			const replica = engine.replica(ws);
			for (const r of items ?? [])
				if (r.entity === 'page' || r.entity === 'space')
					replica?.remote(r.entity, r.id, r.fields, r.clocks);
			const { restorePage } = await import('#lib/sync/pages.js');
			await restorePage(ws, row.id);
			items =
				items?.filter((r) => {
					const now =
						r.entity === 'page'
							? replica?.page(r.id)
							: r.entity === 'space'
								? replica?.space(r.id)
								: null;
					return !now || now.deletedAt;
				}) ?? null;
		} else if (row.entity === 'folder' || row.entity === 'file') {
			// What it held comes back with it, and the folders above it.
			const replica = engine.replica(ws);
			for (const r of items ?? [])
				if (r.entity === 'folder' || r.entity === 'file')
					replica?.remote(r.entity, r.id, r.fields, r.clocks);
			const { restoreItem } = await import('#lib/sync/files.js');
			await restoreItem(ws, { kind: row.entity, id: row.id });
			const live = new Set(
				(items ?? [])
					.filter((r) => {
						const now =
							r.entity === 'folder'
								? replica?.folder(r.id)
								: r.entity === 'file'
									? replica?.file(r.id)
									: null;
						return now && !now.deletedAt;
					})
					.map((r) => r.id)
			);
			items = items?.filter((r) => !live.has(r.id)) ?? null;
		} else if (row.entity === 'space') {
			// With the pages deleted from it while it was in the trash.
			const replica = engine.replica(ws);
			for (const r of items ?? [])
				if (r.id === row.id || (r.entity === 'page' && r.fields.space_id === row.id))
					replica?.remote(r.entity as 'page' | 'space', r.id, r.fields, r.clocks);
			const { setSpaceDeleted } = await import('#lib/sync/pages.js');
			await setSpaceDeleted(ws, row.id, false);
			items =
				items?.filter(
					(r) => r.id !== row.id && (r.entity !== 'page' || replica?.page(r.id)?.deletedAt !== null)
				) ?? null;
		} else {
			await restore(ws, row);
			items = items?.filter((r) => r.id !== row.id) ?? null;
		}
		toasts.show(`Restored ${nameOf(row)}`);
	}
</script>

<svelte:head><title>Trash · Preston</title></svelte:head>

<header class="page"><h1>Trash</h1></header>
{#if error}
	<EmptyState title="The trash needs a connection" hint={error} />
{:else if items === null}
	<p class="loading">Loading…</p>
{:else if items.length === 0}
	<EmptyState
		title="The trash is empty"
		hint="Deleted writing projects, series, sections and pages stay here for 30 days."
	/>
{:else}
	<p class="hint">
		Deleted writing projects, series, sections and pages stay here for 30 days, then are gone for
		good.
	</p>
	<ul aria-label="Deleted items">
		{#each shown as row (row.id)}
			{@const Icon = ICONS[row.entity] ?? FileIcon}
			<li>
				<Icon size={16} />
				<span class="name">{nameOf(row)}</span>
				<span class="when"
					>{whatIs(row)}, deleted {relative(
						deletedWhen(row.fields.deleted_at, row.trashedAt)
					)}{keptFor(row)}</span
				>
				<span class="acts">
					{#if mayEmpty && heldFor(row)}
						<Button
							title="Delete its pages, so that it is not kept"
							size="sm"
							onclick={() => (emptying = row)}
							>Delete pages…<span class="visually-hidden">: {nameOf(row)}</span></Button
						>
					{/if}
					<Button title="Bring this back from the trash" size="sm" onclick={() => bringBack(row)}
						>Restore<span class="visually-hidden">: {nameOf(row)}</span></Button
					>
				</span>
			</li>
		{/each}
	</ul>
{/if}

{#if emptying}
	{@const row = emptying}
	{@const held = heldFor(row)}
	{#await import('#lib/components/files/ConfirmDialog.svelte') then { default: ConfirmDialog }}
		<ConfirmDialog
			title={`Delete the pages of the ${nameOf(row)}?`}
			action="Delete pages"
			onclose={() => (emptying = null)}
			onconfirm={() => void empty(row)}
		>
			<p>
				{held?.pages === 1
					? 'Its page, with everything on it, is'
					: `Its ${held?.pages} pages, with everything on them, are`}
				lost to {held?.lose}. You can restore them with it for 30 days, then they are gone for good.
			</p>
		</ConfirmDialog>
	{/await}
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
