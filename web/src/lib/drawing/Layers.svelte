<script lang="ts">
	// The layers and what is in them, highest first: picked, named, hidden, locked, and dragged or
	// moved with the keys into another order, group or layer.
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import Eye from '@lucide/svelte/icons/eye';
	import EyeOff from '@lucide/svelte/icons/eye-off';
	import LayersIcon from '@lucide/svelte/icons/layers';
	import Lock from '@lucide/svelte/icons/lock';
	import LockOpen from '@lucide/svelte/icons/lock-open';
	import Plus from '@lucide/svelte/icons/plus';
	import { tick } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import type { Board } from './board.svelte';
	import { ICONS } from './icons';
	import { MAX_NAME } from './model';
	import { groupsAround, type Item, type Layer } from './tree';
	import { listName } from './words';

	interface Props {
		board: Board;
		/** Something was picked here: the canvas may show it. */
		onpick?: (id: string) => void;
	}
	let { board, onpick }: Props = $props();

	interface Row {
		/** Empty for a first layer without a row. */
		id: string;
		of: Item | Layer;
		layer: boolean;
		group: boolean;
		depth: number;
		name: string;
		/** Hidden or locked itself, whatever it is in. */
		hidden: boolean;
		locked: boolean;
	}
	const folded = new SvelteSet<string>();
	const rows = $derived.by(() => {
		const out: Row[] = [];
		const add = (of: Item | Layer, layer: boolean, depth: number) => {
			const s = of.shape;
			const id = s?.id ?? '';
			out.push({
				...{ id, of, layer, depth, group: s?.kind === 'group' },
				name: layer ? board.layerName(of as Layer) : listName(s!, board.byId),
				hidden: s?.style.hidden === true,
				locked: s?.style.locked === true
			});
			if (!folded.has(id)) for (const i of [...of.items].reverse()) add(i, false, depth + 1);
		};
		for (const l of [...board.tree.layers].reverse()) add(l, true, 0);
		return out;
	});

	let list = $state<HTMLUListElement>();
	/** The row the keys are on: the only one that Tab stops at. */
	let at = $state<string | null>(null);
	const here = $derived(rows.some((r) => r.id === at) ? at : (rows[0]?.id ?? null));
	const rowAt = (id: string) => list?.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`);
	async function go(id: string) {
		at = id;
		await tick();
		rowAt(id)?.querySelector<HTMLElement>('.name')?.focus();
	}

	function pick(r: Row, more: boolean) {
		at = r.id;
		if (!r.layer) board.enter(groupsAround(board.tree, r.id)[0] ?? null);
		board.pick(r.id, more && !r.layer);
		onpick?.(r.id);
	}
	const hide = (r: Row) =>
		void board.mark(r.of, { hidden: !r.hidden }, `${r.hidden ? 'Showing' : 'Hidden:'} ${r.name}`);
	const lock = (r: Row) =>
		void board.mark(r.of, { locked: !r.locked }, `${r.locked ? 'Unlocked' : 'Locked'} ${r.name}`);

	let naming = $state<string | null>(null);
	let typed = $state('');
	let isLeft = false;
	async function rename(r: Row) {
		at = naming = r.id;
		typed = r.of.shape?.style.name ?? (r.layer ? r.name : '');
		isLeft = false;
		await tick();
		const field = rowAt(r.id)?.querySelector('input');
		field?.focus();
		field?.select();
	}
	function named(r: Row, keep: boolean, back: boolean) {
		if (isLeft) return;
		isLeft = true;
		naming = null;
		if (keep && typed !== (r.of.shape?.style.name ?? (r.layer ? r.name : '')))
			void board.mark(r.of, { name: typed }, `Named ${typed.trim() || r.name}`);
		if (back) void go(r.id);
	}
	async function add() {
		const id = await board.addLayer();
		if (id) await go(id);
	}

	async function onkeydown(e: KeyboardEvent, r: Row) {
		const i = rows.indexOf(r);
		const mod = e.ctrlKey || e.metaKey;
		const done = () => {
			e.preventDefault();
			e.stopPropagation();
		};
		if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
			done();
			await board.step(r.id, e.key === 'ArrowUp');
			// A first layer has a row, and with it an ID, once it has been moved.
			await go(rows.some((x) => x.id === r.id) ? r.id : (rows.find((x) => x.layer)?.id ?? ''));
			return;
		}
		if (mod || e.altKey) return;
		const to = { ArrowUp: rows[i - 1], ArrowDown: rows[i + 1], Home: rows[0], End: rows.at(-1) };
		if (e.key in to) {
			done();
			const next = to[e.key as keyof typeof to];
			if (next) await go(next.id);
		} else if (e.key === 'ArrowLeft') {
			done();
			if ((r.layer || r.group) && r.of.items.length && !folded.has(r.id)) folded.add(r.id);
			else {
				const up = rows.slice(0, i).findLast((x) => x.depth < r.depth);
				if (up) await go(up.id);
			}
		} else if (e.key === 'ArrowRight') {
			done();
			if (folded.has(r.id)) folded.delete(r.id);
			else if (rows[i + 1]?.depth > r.depth) await go(rows[i + 1].id);
		} else if (e.key === ' ') {
			done();
			pick(r, true);
		} else if (e.key === 'F2') {
			done();
			await rename(r);
		} else if (e.key === 'Delete' || e.key === 'Backspace') {
			done();
			if (!board.selection.has(r.id)) board.pick(r.id);
			await board.remove();
			const next = rows[Math.min(i, rows.length - 1)];
			if (next) await go(next.id);
		} else if (e.key.toLowerCase() === 'h' || e.key.toLowerCase() === 'l') {
			done();
			if (e.key.toLowerCase() === 'h') hide(r);
			else lock(r);
		}
	}

	// Dragged with a pointer of our own rather than the browser's drag, which the page an editor
	// is in may use for something else. A finger scrolls the list instead.
	type Over = { id: string; where: 'above' | 'below' | 'into' };
	type Drag =
		| { is: 'none' }
		/** Held down, and not moved far enough to be a drag. */
		| { is: 'pressed'; id: string; x: number; y: number }
		| { is: 'dragging'; id: string; over: Over | null }
		/** The click that ends a drag is none. */
		| { is: 'let go' };
	let drag = $state.raw<Drag>({ is: 'none' });
	const over = $derived(drag.is === 'dragging' ? drag.over : null);
	function onpointerdown(e: PointerEvent, r: Row) {
		drag = { is: 'none' };
		if (e.button !== 0 || e.pointerType === 'touch' || board.readonly || r.of.locked) return;
		if (naming === r.id || !(e.target as Element).closest('.name')) return;
		drag = { is: 'pressed', id: r.id, x: e.clientX, y: e.clientY };
	}
	function onpointermove(e: PointerEvent) {
		if (drag.is === 'pressed') {
			if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
			drag = { is: 'dragging', id: drag.id, over: null };
		}
		if (drag.is === 'dragging') drag = { ...drag, over: overAt(e, drag.id) };
	}
	function overAt(e: PointerEvent, dragged: string): Over | null {
		const row = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-row]');
		const r = row && list?.contains(row) ? rows.find((x) => x.id === row.dataset.row) : undefined;
		if (!row || !r) return null;
		const b = row.getBoundingClientRect();
		const y = (e.clientY - b.top) / b.height;
		const isLayer = rows.find((x) => x.id === dragged)?.layer;
		if (r.layer && !isLayer) return { id: r.id, where: 'into' };
		if (r.group && !isLayer && y > 0.3 && y < 0.7) return { id: r.id, where: 'into' };
		return { id: r.id, where: y < 0.5 ? 'above' : 'below' };
	}
	function onpointerup() {
		const d = drag;
		if (d.is === 'pressed') drag = { is: 'none' };
		if (d.is !== 'dragging') return;
		drag = { is: 'let go' };
		if (d.over) void board.drop(d.id, d.over.id, d.over.where);
	}
</script>

<svelte:window {onpointermove} {onpointerup} onpointercancel={onpointerup} />

<div class="layers">
	<div class="head">
		<h3 id="drawing-layers">Layers</h3>
		{#if !board.readonly}
			<button type="button" class="icon" aria-label="New layer" title="New layer" onclick={add}
				><Plus size={16} aria-hidden="true" /></button
			>
		{/if}
	</div>
	<ul bind:this={list} aria-labelledby="drawing-layers">
		{#each rows as r (r.id)}
			{@const Icon = r.layer ? LayersIcon : ICONS[r.of.shape!.kind]}
			{@const stop = r.id === here ? 0 : -1}
			{@const isDim = r.of.hidden}
			<li
				data-row={r.id}
				class:on={board.selection.has(r.id)}
				class:layer={r.layer}
				class:dim={isDim}
				class:above={over?.id === r.id && over.where === 'above'}
				class:below={over?.id === r.id && over.where === 'below'}
				class:into={over?.id === r.id && over.where === 'into'}
				style:--depth={r.depth}
				onpointerdown={(e) => onpointerdown(e, r)}
			>
				{#if (r.group || r.layer) && r.of.items.length}
					<button
						type="button"
						class="twist"
						tabindex="-1"
						aria-label="{folded.has(r.id) ? 'Show' : 'Fold'} what is in {r.name}"
						aria-expanded={!folded.has(r.id)}
						onclick={() => (folded.has(r.id) ? folded.delete(r.id) : folded.add(r.id))}
						>{#if folded.has(r.id)}<ChevronRight size={12} aria-hidden="true" />{:else}<ChevronDown
								size={12}
								aria-hidden="true"
							/>{/if}</button
					>
				{/if}
				{#if naming === r.id}
					<span class="mark"><Icon size={14} aria-hidden="true" /></span>
					<input
						type="text"
						aria-label="Name of {r.name}"
						maxlength={MAX_NAME}
						bind:value={typed}
						onblur={() => named(r, true, false)}
						onkeydown={(e) => {
							e.stopPropagation();
							if (e.key !== 'Enter' && e.key !== 'Escape') return;
							e.preventDefault();
							named(r, e.key === 'Enter', true);
						}}
					/>
				{:else}
					<button
						type="button"
						class="name"
						tabindex={stop}
						aria-label={r.layer ? `${r.name}, a layer` : undefined}
						aria-pressed={board.selection.has(r.id)}
						onclick={(e) => drag.is !== 'let go' && pick(r, e.shiftKey || e.ctrlKey || e.metaKey)}
						ondblclick={() => !board.readonly && rename(r)}
						onfocus={() => (at = r.id)}
						onkeydown={(e) => onkeydown(e, r)}
						><Icon size={14} aria-hidden="true" /><span>{r.name}</span></button
					>
				{/if}
				<button
					type="button"
					class="icon lock"
					class:set={r.locked}
					tabindex={stop}
					aria-label="Lock {r.name}"
					aria-pressed={r.locked}
					title={r.locked ? 'Unlock' : 'Lock'}
					onclick={() => lock(r)}
					>{#if r.locked}<Lock size={13} aria-hidden="true" />{:else}<LockOpen
							size={13}
							aria-hidden="true"
						/>{/if}</button
				>
				<button
					type="button"
					class="icon"
					tabindex={stop}
					aria-label="Hide {r.name}"
					aria-pressed={r.hidden}
					title={r.hidden ? 'Show' : 'Hide'}
					onclick={() => hide(r)}
					>{#if r.hidden}<EyeOff size={13} aria-hidden="true" />{:else}<Eye
							size={13}
							aria-hidden="true"
						/>{/if}</button
				>
			</li>
		{/each}
	</ul>
</div>

<style>
	.layers {
		padding: var(--space-3) var(--space-2);
		font-size: var(--text-sm);
	}
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 0 var(--space-1) var(--space-1);
	}
	h3 {
		font-size: var(--text-sm);
	}
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		user-select: none;
		position: relative;
		display: flex;
		align-items: center;
		min-height: max(var(--tap-min), 28px);
		padding-left: calc(var(--depth) * 14px + 10px);
		border-radius: var(--radius-sm);
		color: var(--text-secondary);
		content-visibility: auto;
		contain-intrinsic-height: 28px;
	}
	li:hover {
		background: var(--row-hover-bg);
	}
	li.layer {
		color: var(--text-primary);
		font-weight: 600;
	}
	li.on {
		background: var(--accent-soft);
		color: var(--text-primary);
	}
	li.dim .name {
		opacity: 0.6;
	}
	li.above {
		box-shadow: inset 0 2px 0 var(--accent);
	}
	li.below {
		box-shadow: inset 0 -2px 0 var(--accent);
	}
	li.into {
		box-shadow: inset 0 0 0 2px var(--accent);
	}
	.name {
		display: flex;
		flex: 1;
		align-items: center;
		gap: var(--space-2);
		align-self: stretch;
		min-width: 0;
		padding: 0 var(--space-1);
		border: 0;
		border-radius: var(--radius-sm);
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: left;
		cursor: pointer;
	}
	.name > span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.name :global(svg),
	.mark {
		flex: none;
	}
	.mark {
		display: flex;
		padding: 0 var(--space-1);
	}
	input {
		flex: 1;
		min-width: 0;
		height: 24px;
		padding: 0 var(--space-1);
		border: var(--border-width) solid var(--border-control);
		border-radius: var(--input-radius);
		background: var(--input-bg);
		color: var(--text-primary);
		font: inherit;
	}
	.icon,
	.twist {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex: none;
		min-width: max(var(--tap-min), 24px);
		min-height: max(var(--tap-min), 24px);
		padding: 0;
		border: 0;
		border-radius: var(--radius-sm);
		background: transparent;
		color: inherit;
		cursor: pointer;
	}
	.icon:hover {
		background: var(--button-ghost-hover);
	}
	/* Seen once a row is pointed at or in use, or its shape is locked. */
	.lock:not(.set) {
		opacity: 0;
	}
	li:hover .lock,
	li:focus-within .lock {
		opacity: 1;
	}
	.twist {
		position: absolute;
		top: 0;
		bottom: 0;
		left: calc(var(--depth) * 14px - 1px);
		z-index: 1;
		width: 14px;
		min-width: 0;
		opacity: 0;
	}
	li:hover .twist,
	li:focus-within .twist,
	.twist[aria-expanded='false'] {
		opacity: 1;
	}
	@media (pointer: coarse) {
		.lock:not(.set) {
			opacity: 0.4;
		}
		.twist {
			opacity: 1;
		}
	}
</style>
