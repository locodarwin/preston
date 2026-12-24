<script lang="ts">
	// An Excel workbook, read only: each sheet a tab, its cells as last saved. A worker reads
	// it and gives back plain data (files/sheets.ts), and this page builds its own table from
	// that, some rows at a time, so that a large one never holds it up.
	import type { OfficeReason } from '../../../files/office';
	import { readExcel, reasonOf } from '../../../files/preview';
	import { columnName, type ViewSheet } from '../../../files/sheets';
	import Button from '../../Button.svelte';

	let { src, name, onfail }: { src: string; name: string; onfail?: (why?: OfficeReason) => void } =
		$props();

	/** How many cells are put on the page at a time. */
	const AT_ONCE = 4_000;

	let sheets = $state.raw<ViewSheet[] | null>(null);
	let at = $state(0);
	let frozen = $state(true);
	let drawn = $state(0);
	const uid = $props.id();

	$effect(() => {
		const stop = new AbortController();
		sheets = null;
		at = 0;
		readExcel(src, stop.signal).then(
			(read) => (sheets = read),
			(err: unknown) => {
				if (!stop.signal.aborted) onfail?.(reasonOf(err) ?? undefined);
			}
		);
		return () => stop.abort();
	});

	const sheet = $derived(sheets?.[at] ?? null);
	const cut = $derived(
		sheet !== null &&
			(sheet.totalRows > sheet.rows.length || sheet.totalColumns > sheet.columns.length)
	);
	const count = (n: number) => n.toLocaleString('en-US');

	// The rows go on the page over as many frames as they need.
	$effect(() => {
		if (!sheet) return;
		const { rows, columns } = sheet;
		const step = Math.max(1, Math.ceil(AT_ONCE / Math.max(1, columns.length)));
		let frame = 0;
		drawn = step;
		let up = step;
		const more = () => {
			drawn = up += step;
			if (up < rows.length) frame = requestAnimationFrame(more);
		};
		if (up < rows.length) frame = requestAnimationFrame(more);
		return () => cancelAnimationFrame(frame);
	});

	// The sheets' tabs: Left and Right move between them, as in any list of tabs.
	function tabKeys(e: KeyboardEvent) {
		if (!sheets) return;
		const n = sheets.length;
		const to = { ArrowRight: (at + 1) % n, ArrowLeft: (at - 1 + n) % n, Home: 0, End: n - 1 }[
			e.key
		];
		if (to === undefined) return;
		e.preventDefault();
		at = to;
		requestAnimationFrame(() => document.getElementById(`${uid}-tab-${to}`)?.focus());
	}
</script>

<div class="excel">
	<div class="bar" role="toolbar" aria-label="Workbook">
		<Button
			size="sm"
			variant="ghost"
			aria-pressed={frozen}
			title="Keep the top row in view as the sheet scrolls"
			onclick={() => (frozen = !frozen)}>Freeze top row</Button
		>
		{#if cut && sheet}
			<span class="note"
				>Showing {count(sheet.rows.length)} of {count(sheet.totalRows)} rows and {sheet.columns
					.length} of {count(sheet.totalColumns)} columns. Download it for the rest.</span
			>
		{/if}
	</div>
	{#if !sheets}
		<p class="loading" role="status">Reading {name}…</p>
	{:else if !sheet}
		<p class="loading">This workbook has no sheets to show.</p>
	{:else}
		<div
			class="body"
			id={`${uid}-panel`}
			role="tabpanel"
			aria-labelledby={`${uid}-tab-${at}`}
			tabindex="0"
		>
			<table class:frozen aria-label={sheet.name}>
				<colgroup>
					<col class="numbers" />
					{#each sheet.columns as c (c.index)}
						<col style:width="{c.width}px" />
					{/each}
				</colgroup>
				<thead>
					<tr>
						<td class="corner"></td>
						{#each sheet.columns as c (c.index)}
							<th scope="col">{columnName(c.index)}</th>
						{/each}
					</tr>
				</thead>
				<tbody>
					{#each sheet.rows.slice(0, drawn) as r, i (r.index)}
						<tr class:first={i === 0}>
							<th scope="row">{r.index + 1}</th>
							{#each r.cells as cell, j (j)}
								{#if cell}
									<td
										colspan={cell.colspan > 1 ? cell.colspan : undefined}
										rowspan={cell.rowspan > 1 ? cell.rowspan : undefined}
										class:bold={cell.bold}
										class:number={cell.number}>{cell.text}</td
									>
								{/if}
							{/each}
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
		{#if sheets.length > 1}
			<div class="sheets" role="tablist" aria-label="Sheets">
				{#each sheets as s, i (i)}
					<button
						type="button"
						role="tab"
						id={`${uid}-tab-${i}`}
						aria-selected={i === at}
						aria-controls={`${uid}-panel`}
						tabindex={i === at ? 0 : -1}
						onclick={() => (at = i)}
						onkeydown={tabKeys}>{s.name || `Sheet ${i + 1}`}</button
					>
				{/each}
			</div>
		{/if}
	{/if}
</div>

<style>
	.excel {
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 0;
	}
	.bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3) calc(var(--space-2) + 1px - var(--border-width));
		border-bottom: var(--border-width) solid var(--border);
	}
	.note,
	.loading {
		font-size: var(--text-sm);
		color: var(--text-secondary);
	}
	.loading {
		padding: var(--space-5);
	}
	.body {
		flex: 1;
		min-height: 0;
		overflow: auto;
		background: var(--surface-0);
	}
	.body:focus-visible {
		outline: none;
		box-shadow: inset var(--focus-ring);
	}
	table {
		border-collapse: separate;
		border-spacing: 0;
		table-layout: fixed;
		font-size: var(--text-sm);
		color: var(--text-primary);
	}
	col.numbers {
		width: 48px;
	}
	th,
	td {
		padding: 2px calc(var(--space-2) + 1px - var(--border-width)) calc(3px - var(--border-width))
			var(--space-2);
		border-right: var(--border-width) solid var(--border);
		border-bottom: var(--border-width) solid var(--border);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		vertical-align: top;
	}
	thead th,
	.corner,
	tbody th {
		background: var(--surface-2);
		color: var(--text-secondary);
		font-weight: 500;
		text-align: center;
	}
	thead th,
	.corner {
		position: sticky;
		top: 0;
		z-index: 2;
		box-sizing: border-box;
		height: 26px;
	}
	tbody th {
		position: sticky;
		left: 0;
		z-index: 1;
	}
	.corner {
		left: 0;
		z-index: 3;
	}
	/* The first row under the letters, kept in view. */
	.frozen tr.first td,
	.frozen tr.first th {
		position: sticky;
		top: 26px;
		z-index: 1;
		background: var(--surface-1);
	}
	.frozen tr.first th {
		z-index: 2;
		background: var(--surface-2);
	}
	td.bold {
		font-weight: 650;
	}
	td.number {
		text-align: right;
		font-variant-numeric: tabular-nums;
	}
	.sheets {
		display: flex;
		gap: 2px;
		overflow-x: auto;
		padding: calc(var(--space-1) + 1px - var(--border-width)) var(--space-2) 0;
		border-top: var(--border-width) solid var(--border);
		background: var(--surface-1);
	}
	.sheets button {
		min-height: max(var(--tap-min), 30px);
		padding: 0 var(--space-3);
		border: none;
		border-bottom: 2px solid transparent;
		background: none;
		color: var(--text-secondary);
		font: inherit;
		font-size: var(--text-sm);
		white-space: nowrap;
		cursor: pointer;
	}
	.sheets button[aria-selected='true'] {
		border-bottom-color: var(--accent);
		color: var(--text-primary);
		font-weight: 600;
	}
	.sheets button:focus-visible {
		outline: none;
		box-shadow: var(--focus-ring);
	}
	/* A phone: the controls on one row, scrolled sideways if they need more. */
	@media (max-width: 720px) {
		.bar {
			flex-wrap: nowrap;
			overflow-x: auto;
			scrollbar-width: none;
		}
		.bar > * {
			flex: none;
		}
	}
</style>
