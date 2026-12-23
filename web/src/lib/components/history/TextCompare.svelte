<script lang="ts">
	// Two versions of a note as one: what is only in the earlier struck through,
	// what is only in the later underlined, each in its place. With onrestore,
	// a paragraph that changed can be put back by itself.
	import '../../styles/doctext.css';
	import './text.css';
	import Undo2 from '@lucide/svelte/icons/undo-2';
	import type { Node as PNode } from '@tiptap/pm/model';
	import { tick } from 'svelte';
	import type { Comparison, Row } from './compare';
	import { drawRow, withPictures } from './draw';

	interface Props {
		then: PNode[];
		now: PNode[];
		comparison: Comparison;
		/** Puts one row back as it was. True when it did. */
		onrestore?: (row: Row) => Promise<boolean>;
	}
	let { then, now, comparison, onrestore }: Props = $props();

	let root = $state<HTMLElement>();
	const changed = $derived(comparison.rows.filter((r) => r.kind !== 'same').length);

	/** Rows that say the same keep their place on the note while others change. */
	const keyed = $derived.by(() => {
		const seen: Record<string, number> = {};
		return comparison.rows.map((row) => {
			const text = [...then.slice(...row.then), ...now.slice(...row.now)]
				.map((b) => b.textContent)
				.join('\n');
			const base = `${row.kind} ${text}`;
			seen[base] = (seen[base] ?? 0) + 1;
			return { row, key: `${base} ${seen[base]}` };
		});
	});

	function draw(row: Row) {
		return (el: HTMLElement) => {
			const { nodes, letGo } = withPictures(() => drawRow(row, then, now));
			el.replaceChildren(...nodes);
			return letGo;
		};
	}

	/** Goes to the next change below the top of the window, or the one above it. */
	export function step(way: 1 | -1) {
		const all = [...(root?.querySelectorAll<HTMLElement>('[data-changed]') ?? [])];
		if (!all.length) return;
		const top = scroller()?.getBoundingClientRect().top ?? 0;
		const at = all.findIndex((el) => el === document.activeElement);
		let to: HTMLElement | undefined;
		if (at >= 0) to = all[at + way];
		else if (way > 0) to = all.find((el) => el.getBoundingClientRect().top >= top - 1);
		else to = all.findLast((el) => el.getBoundingClientRect().top < top);
		to ??= way > 0 ? all[0] : all.at(-1);
		to?.scrollIntoView({ block: 'center' });
		to?.focus({ preventScroll: true });
	}
	function scroller(): HTMLElement | null {
		let el = root?.parentElement ?? null;
		while (el && !/auto|scroll/.test(getComputedStyle(el).overflowY)) el = el.parentElement;
		return el;
	}

	const NAMES = {
		added: 'Added',
		removed: 'Removed',
		changed: 'Changed',
		format: 'Formatting changed'
	};
	const labelOf = (row: Row) =>
		row.kind === 'added'
			? 'Remove this paragraph'
			: row.kind === 'format'
				? 'Restore the formatting of this paragraph'
				: 'Restore this paragraph';
	const startOf = (row: Row) => {
		const text = (row.kind === 'added' ? now[row.now[0]] : then[row.then[0]])?.textContent ?? '';
		return text.length > 40 ? `${text.slice(0, 40).trimEnd()}…` : text;
	};

	async function restore(row: Row, e: MouseEvent) {
		const all = () => [...(root?.querySelectorAll<HTMLElement>('[data-changed]') ?? [])];
		const at = all().indexOf((e.currentTarget as HTMLElement).closest('[data-changed]')!);
		if (!(await onrestore?.(row))) return;
		await tick();
		// Its button is gone: on to the change that is there now.
		const next = all()[at] ?? all().at(-1);
		(next ?? root)?.focus({ preventScroll: true });
	}
</script>

<div
	class="hist-text hist-colors doc-text"
	class:gutter={onrestore && changed}
	bind:this={root}
	tabindex="-1"
>
	{#each keyed as { row, key } (key)}
		{#if row.kind === 'same'}
			<div class="hist-row"><div class="hist-body" {@attach draw(row)}></div></div>
		{:else}
			<div class="hist-row" data-changed role="group" aria-label={NAMES[row.kind]} tabindex="-1">
				<div class="hist-body" {@attach draw(row)}></div>
				{#if row.kind === 'format'}<span class="note">Formatting changed</span>{/if}
				{#if onrestore}
					<button
						type="button"
						class="put"
						title={labelOf(row)}
						aria-label={[labelOf(row), startOf(row)].filter(Boolean).join(': ')}
						onclick={(e) => void restore(row, e)}><Undo2 size={16} /></button
					>
				{/if}
			</div>
		{/if}
	{/each}
</div>

<style>
	.hist-text:focus-visible {
		outline: none;
		box-shadow: none;
	}
	.hist-row {
		position: relative;
		border-radius: var(--radius-sm);
	}
	/* The button stands in the margin, level with the first line. */
	.gutter {
		padding: 0 40px;
	}
	.put {
		position: absolute;
		top: 0;
		right: -40px;
		display: grid;
		place-items: center;
		width: 32px;
		height: 32px;
		border: none;
		border-radius: var(--radius-md);
		background: none;
		color: var(--text-secondary);
		opacity: 0;
		cursor: pointer;
	}
	.hist-row:hover > .put,
	.hist-row:focus-within > .put,
	.put:focus-visible {
		opacity: 1;
	}
	.put:hover {
		background: var(--button-ghost-hover);
		color: var(--text-primary);
	}
	.note {
		display: inline-block;
		padding: 0 var(--space-2);
		border-radius: var(--radius-full);
		background: var(--surface-2);
		color: var(--text-secondary);
		font-family: var(--font-ui);
		font-size: var(--text-xs);
	}
	@media (hover: none) {
		.put {
			opacity: 1;
		}
	}
	@media (max-width: 720px) {
		.gutter {
			padding: 0 var(--touch-target) 0 0;
		}
		.put {
			right: calc(-1 * var(--touch-target));
			width: var(--touch-target);
			height: var(--touch-target);
		}
	}
</style>
