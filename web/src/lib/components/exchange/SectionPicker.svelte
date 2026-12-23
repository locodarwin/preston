<script lang="ts">
	// The book's sections with a box beside each, to choose some of them.
	import { numbersOf } from '../../book/numbers';
	import { sectionName } from '../../book/names';
	import { flat, treeOf } from '../../book/tree';
	import type { SectionRow } from '../../manuscript/source';
	import { choosable, choose, partlyChosen } from './sectionChoice';

	interface Props {
		rows: readonly SectionRow[];
		chosen: ReadonlySet<string>;
		/** What the book is written in, which its numbers are written in too. */
		language?: string;
		onchange: (chosen: Set<string>) => void;
	}
	let { rows, chosen, language, onchange }: Props = $props();
	const open = $derived(choosable(rows));
	const list = $derived(flat(treeOf([...open])));
	const numbers = $derived(numbersOf(rows));
	const some = $derived(partlyChosen(open, chosen));
</script>

<fieldset>
	<legend class="visually-hidden">Sections to export</legend>
	{#each list as { section, depth } (section.id)}
		<label class={section.kind} style:--depth={depth - 1}>
			<input
				type="checkbox"
				checked={chosen.has(section.id)}
				indeterminate={some.has(section.id)}
				onchange={(e) => onchange(choose(open, chosen, section.id, e.currentTarget.checked))}
			/>
			<span>{sectionName(section, numbers.get(section.id), language)}</span>
		</label>
	{/each}
</fieldset>

<style>
	fieldset {
		display: grid;
		max-height: 260px;
		margin: 0;
		padding: var(--space-1);
		overflow-y: auto;
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-md);
	}
	label {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-height: max(var(--tap-min), 28px);
		padding: 0 var(--space-2) 0 calc(var(--space-2) + var(--depth) * 18px);
		border-radius: var(--radius-sm);
		font-size: var(--text-sm);
		cursor: pointer;
	}
	label:hover {
		background: var(--surface-2);
	}
	label.part {
		font-weight: 600;
	}
	span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	input:indeterminate {
		background: linear-gradient(var(--accent), var(--accent)) center / 8px 2px no-repeat;
		border-color: var(--accent);
	}
</style>
