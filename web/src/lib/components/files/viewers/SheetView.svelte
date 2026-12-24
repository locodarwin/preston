<script lang="ts">
	// An Excel workbook, read only: each sheet a tab, its cells as last saved. A worker reads
	// it and gives back plain data (files/sheets.ts), and this page builds its own table from
	// that, of only the rows in view and some at a time, so that a large one never holds it up.
	import { untrack } from 'svelte';
	import type { OfficeReason } from '../../../files/office';
	import { readExcel, reasonOf } from '../../../files/preview';
	import { columnName, type ViewCell, type ViewSheet } from '../../../files/sheets';
	import Button from '../../Button.svelte';

	let { src, name, onfail }: { src: string; name: string; onfail?: (why?: OfficeReason) => void } =
		$props();

	/** How many cells are put on the page at a time, and how many rows around those in view. */
	const AT_ONCE = 1_000;
	const AROUND = 10;

	let sheets = $state.raw<ViewSheet[] | null>(null);
	let at = $state(0);
	let frozen = $state(true);
	let body = $state<HTMLElement>();
	/** Every row is as high as this: a cell has one line. */
	let height = $state(26);
	/** The rows that are put on the page of a sheet: from this one, and up to but not with that one. */
	let put = $state.raw<{ of: ViewSheet | null; from: number; to: number }>({
		...{ of: null, from: 0, to: 0 }
	});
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
	/** The same for this sheet: none yet, if it has only now been chosen. The first is always there too. */
	const drawn = $derived(put.of === sheet ? put : { of: sheet, from: 0, to: 0 });
	const cut = $derived(
		sheet !== null &&
			(sheet.totalRows > sheet.rows.length || sheet.totalColumns > sheet.columns.length)
	);
	const count = (n: number) => n.toLocaleString('en-US');

	// The rows in view are put on the page over as many frames as they need.
	let frame = 0;
	function draw() {
		cancelAnimationFrame(frame);
		if (!sheet || !body) return;
		const { rows, columns } = sheet;
		const top = Math.floor(body.scrollTop / height);
		const first = Math.max(0, Math.min(rows.length - 1, top) - AROUND);
		const last = Math.min(rows.length, top + Math.ceil(body.clientHeight / height) + AROUND);
		const step = Math.max(1, Math.floor(AT_ONCE / Math.max(1, columns.length)));
		let { from, to } = drawn;
		// Those that are there already stay; the others go, and new ones come on either side.
		[from, to] = [Math.max(from, first), Math.min(to, last)];
		if (from >= to) from = to = Math.min(Math.max(first, top), last);
		if (to < last) to = Math.min(last, to + step);
		else from = Math.max(first, from - step);
		if (from !== drawn.from || to !== drawn.to) put = { of: sheet, from, to };
		if (from > first || to < last) frame = requestAnimationFrame(draw);
	}
	$effect(() => {
		if (!sheet || !body) return;
		const at = body;
		at.scrollTop = 0;
		untrack(draw);
		const sizes = new ResizeObserver(draw);
		sizes.observe(at);
		return () => {
			sizes.disconnect();
			cancelAnimationFrame(frame);
		};
	});
	/** How high a row came out: with the browser's own text size, not what it is here. */
	$effect(() => {
		if (!drawn.to || !body) return;
		const is = body.querySelector('tbody th')?.getBoundingClientRect().height;
		if (!is || Math.abs(is - height) < 0.1) return;
		height = is;
		untrack(draw);
	});

	/** The cells that go down over more than one row. */
	const tall = $derived(
		sheet?.rows.flatMap(({ cells }, row) =>
			cells.flatMap((c, col) => (c && c.rowspan > 1 ? [{ ...c, row, col }] : []))
		) ?? []
	);
	/** The rows on the page: the first, and those in view. What lies between has a row for all of it. */
	const shown = $derived.by(() => {
		if (!sheet) return [];
		const from = Math.max(1, drawn.from);
		const rows = drawn.to ? [0] : [];
		for (let i = from; i < drawn.to; i++) rows.push(i);
		const at = new Map(rows.map((row, i) => [row, i]));
		/** How many of the page's rows a cell goes over, from the one it begins in there. */
		const over = (row: number, until: number) => {
			const inView = Math.max(0, Math.min(until, drawn.to) - Math.max(row, from));
			return row === 0 ? 1 + inView + (from > 1 && until > 1 ? 1 : 0) : Math.max(1, inView);
		};
		return rows.map((row) => {
			const cells: { col: number; text: string; cell: ViewCell; rowspan: number }[] = [];
			sheet.rows[row].cells.forEach((cell, col) => {
				if (cell)
					cells.push({
						...{ col, cell, text: fits(cell, col) },
						rowspan: cell.rowspan > 1 ? over(row, row + cell.rowspan) : 1
					});
			});
			// One that began in a row that is not there goes on here.
			if (row === from)
				for (const c of tall)
					if (!at.has(c.row) && c.row < row && c.row + c.rowspan > row)
						cells.push({
							...{ col: c.col, cell: c, text: '' },
							rowspan: over(row, c.row + c.rowspan)
						});
			return { row, cells: cells.sort((a, b) => a.col - b.col) };
		});
	});
	/** What a cell has room for, and a little more: the rest would be laid out and never seen. */
	function fits({ text, colspan }: ViewCell, col: number): string {
		let width = 0;
		for (let i = col; i < col + colspan; i++) width += sheet!.columns[i]?.width ?? 0;
		const most = Math.ceil(width / 2) + 10;
		return text.length > most ? `${text.slice(0, most)}…` : text;
	}
	const wide = $derived(sheet?.columns.reduce((n, c) => n + c.width, 48) ?? 0);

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
			bind:this={body}
			onscroll={draw}
		>
			<table
				class:frozen
				aria-label={sheet.name}
				aria-rowcount={sheet.rows.length + 1}
				style:width="{wide}px"
			>
				<colgroup>
					<col class="numbers" />
					{#each sheet.columns as c (c.index)}
						<col style:width="{c.width}px" />
					{/each}
				</colgroup>
				<thead>
					<tr aria-rowindex="1">
						<td class="corner"></td>
						{#each sheet.columns as c (c.index)}
							<th scope="col">{columnName(c.index)}</th>
						{/each}
					</tr>
				</thead>
				<tbody>
					{#each shown as { row, cells } (row)}
						{#if row > 1 && row === drawn.from}
							<tr class="gap" style:height="{(row - 1) * height}px" aria-hidden="true"></tr>
						{/if}
						<tr class:first={row === 0} aria-rowindex={row + 2}>
							<th scope="row">{sheet.rows[row].index + 1}</th>
							{#each cells as { col, cell, text, rowspan } (col)}
								<td
									colspan={cell.colspan > 1 ? cell.colspan : undefined}
									rowspan={rowspan > 1 ? rowspan : undefined}
									class:bold={cell.bold}
									class:number={cell.number}>{text}</td
								>
							{/each}
						</tr>
					{/each}
					<tr
						class="gap"
						style:height="{(sheet.rows.length - drawn.to) * height}px"
						aria-hidden="true"
					></tr>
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
		/* On a dense screen what stays can come out a part of a pixel low: this closes the gap. */
		box-shadow: 0 -1px var(--surface-2);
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
		/* A pixel under the letters, so that no gap can come between. */
		top: 25px;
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
