<script module lang="ts">
	// Under a preston. key, so signing out forgets it.
	const KEY = 'preston.notes.table';
	interface Kept {
		/** The template whose notes show, or empty for every note. */
		template?: string;
		by?: string;
		down?: boolean;
	}
	function all(): Record<string, Kept> {
		try {
			const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
			return v && typeof v === 'object' ? (v as Record<string, Kept>) : {};
		} catch {
			return {};
		}
	}
	function keep(id: string, kept: Kept) {
		try {
			localStorage.setItem(KEY, JSON.stringify({ ...all(), [id]: kept }));
		} catch {
			// It is as it was the next time.
		}
	}
</script>

<script lang="ts">
	// A subnotebook's notes as a table, with the fields of a template as its columns. How
	// it is sorted is this device's own; what it is filtered by goes with the page.
	import ArrowDown from '@lucide/svelte/icons/arrow-down';
	import ArrowUp from '@lucide/svelte/icons/arrow-up';
	import FileText from '@lucide/svelte/icons/file-text';
	import { untrack } from 'svelte';
	import { fileUrl } from '../../attachmentUrl';
	import { formatDate } from '../../dates';
	import { Growing } from '../../growing.svelte';
	import { noteHref, placeHref } from '../../notes';
	import { columnsOf, rowsOf, shownRows, templatesOf, type Column } from '../../noteTable';
	import { engine } from '../../sync/engine.svelte';
	import Button from '../Button.svelte';
	import EmptyState from '../EmptyState.svelte';
	import NameIcon from '../NameIcon.svelte';

	let { ws, subnotebookId }: { ws: string; subnotebookId: string } = $props();
	const uid = $props.id();

	let kept = $state<Kept>(untrack(() => all()[subnotebookId] ?? {}));
	let filters = $state<Record<string, string>>({});
	const change = (to: Kept) => {
		kept = { ...kept, ...to };
		keep(subnotebookId, kept);
	};

	const replica = $derived(engine.replica(ws)!);
	const notes = $derived(replica.notes(subnotebookId));
	const used = $derived(templatesOf(notes, replica.templates()));
	const template = $derived(
		kept.template === '' ? undefined : (used.find((t) => t.id === kept.template) ?? used[0])
	);
	const columns = $derived(columnsOf(template, used));
	const rows = $derived(
		rowsOf(replica, template ? notes.filter((n) => n.templateId === template.id) : notes, columns)
	);
	const by = $derived(columns.some((c) => c.id === kept.by) ? kept.by! : 'name');
	const shown = $derived(shownRows(rows, columns, { by, down: !!kept.down }, filters));
	const filtered = $derived(columns.some((c) => filters[c.id]?.trim()));
	const growing = new Growing(() => shown.length);

	const sort = (c: Column) =>
		// Dates start with the newest.
		change({ by: c.id, down: c.id === by ? !kept.down : c.kind === 'time' });
</script>

<div class="table" role="region" aria-label="Notes as a table">
	<div class="top">
		{#if used.length}
			<label for="{uid}-template">Notes</label>
			<select
				id="{uid}-template"
				value={template?.id ?? ''}
				onchange={(e) => {
					filters = {};
					change({ template: e.currentTarget.value });
				}}
			>
				{#each used as t (t.id)}<option value={t.id}>With the template {t.name}</option>{/each}
				<option value="">All notes</option>
			</select>
		{/if}
		<span class="count tabular" role="status"
			>{filtered ? `${shown.length} of ${rows.length}` : rows.length}
			{rows.length === 1 ? 'note' : 'notes'}</span
		>
		{#if filtered}<Button size="sm" onclick={() => (filters = {})}>Clear the filters</Button>{/if}
	</div>
	{#if rows.length}
		<div class="scroll">
			<table>
				<thead>
					<tr>
						{#each columns as c (c.id)}
							<th
								scope="col"
								aria-sort={c.id === by ? (kept.down ? 'descending' : 'ascending') : undefined}
							>
								{#if c.kind === 'picture'}
									{c.name}
								{:else}
									<button type="button" onclick={() => sort(c)}
										>{c.name}{#if c.id === by}{#if kept.down}<ArrowDown size={12} />{:else}<ArrowUp
													size={12}
												/>{/if}{/if}</button
									>
								{/if}
							</th>
						{/each}
					</tr>
					<tr class="filters">
						{#each columns as c (c.id)}
							<td>
								{#if c.choices}
									<select
										aria-label={`Filter by ${c.name}`}
										value={filters[c.id] ?? ''}
										onchange={(e) => (filters[c.id] = e.currentTarget.value)}
									>
										<option value="">Any</option>
										{#each c.choices as choice (choice)}<option>{choice}</option>{/each}
									</select>
								{:else if c.kind !== 'time' && c.kind !== 'picture'}
									<input
										type="search"
										autocomplete="off"
										placeholder="Filter"
										aria-label={`Filter by ${c.name}`}
										value={filters[c.id] ?? ''}
										oninput={(e) => (filters[c.id] = e.currentTarget.value)}
									/>
								{/if}
							</td>
						{/each}
					</tr>
				</thead>
				<tbody>
					<!-- eslint-disable svelte/no-navigation-without-resolve -- they resolve it -->
					{#each shown.slice(0, growing.limit) as r (r.note.id)}
						<tr>
							{#each columns as c (c.id)}
								{@const text = r.text[c.id]}
								{#if c.kind === 'name'}
									<th scope="row">
										<a href={placeHref(subnotebookId, r.note.id)}
											><NameIcon icon={r.note.icon} usual={FileText} />{text}</a
										>
									</th>
								{:else}
									<td class:number={c.kind === 'number'}>
										{#if !text}
											<!-- Nothing. -->
										{:else if c.kind === 'time'}
											{formatDate(new Date(text))}
										{:else if c.kind === 'link'}
											<a href={noteHref({ id: r.of[c.id] })}>{text}</a>
										{:else if c.kind === 'picture'}
											<img src={fileUrl(ws, r.of[c.id])} alt={c.name} loading="lazy" />
										{:else}<span class="text">{text}</span>{/if}
									</td>
								{/if}
							{/each}
						</tr>
					{/each}
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
				</tbody>
			</table>
			{#if !shown.length}<p class="none">No note matches the filters.</p>{/if}
			<div use:growing.more></div>
		</div>
	{:else}
		<EmptyState
			title="No notes yet"
			hint="Notes made from a template show its fields here, to sort and filter by."
		/>
	{/if}
</div>

<style>
	.table {
		display: flex;
		flex-direction: column;
		min-height: 0;
	}
	.top {
		display: flex;
		flex: none;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2) var(--space-3);
		padding: var(--space-3) var(--space-4);
		font-size: var(--text-sm);
	}
	.count {
		color: var(--text-secondary);
	}
	.scroll {
		flex: 1;
		min-height: 0;
		overflow: auto;
	}
	table {
		min-width: 100%;
		border-collapse: collapse;
		font-size: var(--text-sm);
	}
	th,
	td {
		max-width: 320px;
		padding: var(--space-1) var(--space-3);
		border-bottom: var(--border-width) solid var(--row-divider);
		text-align: left;
		vertical-align: top;
	}
	th:first-child,
	td:first-child {
		padding-left: var(--space-4);
	}
	tbody :is(th, td) {
		padding-top: var(--space-2);
		padding-bottom: var(--space-2);
		vertical-align: middle;
	}
	tbody tr:hover {
		background: var(--row-hover-bg);
	}
	thead {
		position: sticky;
		z-index: 1;
		top: 0;
		background: var(--surface-0);
	}
	thead th {
		border-bottom: none;
		color: var(--text-secondary);
		font-weight: 600;
		white-space: nowrap;
	}
	thead button {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		min-height: max(var(--tap-min), 24px);
		padding: 0;
		border: none;
		background: none;
		color: inherit;
		font: inherit;
		cursor: pointer;
	}
	thead button:hover {
		color: var(--text-primary);
	}
	.number {
		font-variant-numeric: tabular-nums;
	}
	.text {
		display: -webkit-box;
		overflow: hidden;
		overflow-wrap: anywhere;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 3;
		line-clamp: 3;
		min-width: 6ch;
	}
	a {
		color: var(--accent-text);
	}
	tbody th {
		min-width: 160px;
	}
	th a {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		color: var(--text-primary);
		font-weight: 600;
		overflow-wrap: anywhere;
	}
	th a > :global(svg) {
		flex: none;
	}
	a:hover {
		text-decoration: underline;
	}
	img {
		display: block;
		max-width: 96px;
		max-height: 64px;
		border-radius: var(--radius-sm);
	}
	input,
	select {
		min-height: max(var(--tap-min), 26px);
		padding: 0 var(--space-2);
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-sm);
		background: var(--input-bg);
		color: var(--text-primary);
		font: inherit;
	}
	.filters :is(input, select) {
		width: 100%;
		min-width: 88px;
	}
	.none {
		padding: var(--space-4);
		color: var(--text-secondary);
	}
</style>
