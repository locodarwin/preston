<script lang="ts">
	// What changed between two drafts, or a draft and now, section by section:
	// each that was added, removed, moved, renamed or written in, under the
	// chapter it is in. Its words are counted as they come, and one is opened to
	// be read word by word.
	import { sectionName } from '../../book/names';
	import { numbersOf } from '../../book/numbers';
	import type { DraftSection, SectionChange } from '../../drafts';
	import type { BookComparison } from './history.svelte';

	interface Props {
		comparison: BookComparison;
		language: string;
		onopen: (sectionId: string) => void;
	}
	let { comparison, language, onopen }: Props = $props();

	interface Line {
		id: string;
		name: string;
		depth: number;
		change: SectionChange;
		changed: boolean;
	}
	const isChanged = (c: SectionChange) =>
		!c.before || !c.after || c.moved || c.renamed || c.textChanged || c.detailsChanged;

	const all = $derived.by((): Line[] => {
		const { before, after, changes } = comparison;
		const numbers = { before: numbersOf(before.sections), after: numbersOf(after.sections) };
		const byId: Record<string, SectionChange> = {};
		for (const c of changes.sections) {
			if (c.before) byId[c.before.id] ??= c;
			if (c.after) byId[c.after.id] = c;
		}
		const depthOf = (s: DraftSection): number => {
			let depth = 0;
			for (let up = s.parentId; up && depth < 6; depth++) {
				const c: SectionChange | undefined = byId[up];
				up = (c?.after ?? c?.before)?.parentId ?? null;
			}
			return depth;
		};
		return changes.sections.map((c) => {
			const s = (c.after ?? c.before)!;
			const number = (c.after ? numbers.after : numbers.before).get(s.id);
			return {
				id: s.id,
				name: sectionName(s, number, language),
				depth: depthOf(s),
				change: c,
				changed: isChanged(c)
			};
		});
	});
	/** Those that changed, and the parts and chapters they are in, to say where they are. */
	const lines = $derived.by(() => {
		const show: Record<string, true> = {};
		const parent: Record<string, string | null> = {};
		for (const l of all) parent[l.id] = (l.change.after ?? l.change.before)!.parentId;
		for (const l of all) {
			if (!l.changed) continue;
			let id: string | null | undefined = l.id;
			while (id && !show[id]) {
				show[id] = true;
				id = parent[id];
			}
		}
		return all.filter((l) => show[l.id]);
	});
	const unchanged = $derived(all.filter((l) => !l.changed).length);
	const was = (l: Line) => {
		const s = l.change.before!;
		return s.title.trim() || sectionName(s, undefined, language);
	};
	const number = (n: number) => n.toLocaleString('en-US');
	const sections = (n: number) => `${number(n)} ${n === 1 ? 'section' : 'sections'}`;
</script>

{#if comparison.changes.same || !lines.length}
	<p class="hint">
		{comparison.changes.namesChanged
			? "Only the book's title, subtitle or author changed."
			: 'Nothing changed.'}
	</p>
{:else}
	<ul aria-label="Changed sections">
		{#each lines as l (l.id)}
			{@const words = comparison.words.get(l.id)}
			<li style:--depth={l.depth}>
				{#if l.changed}
					<button type="button" onclick={() => onopen(l.id)}>
						<span class="name" class:gone={!l.change.after}>{l.name}</span>
						<span class="marks">
							{#if !l.change.before}<span class="mark added">Added</span>
							{:else if !l.change.after}<span class="mark removed">Removed</span>{/if}
							{#if l.change.moved}<span class="mark">Moved</span>{/if}
							{#if l.change.renamed}<span class="mark">Renamed from “{was(l)}”</span>{/if}
							{#if l.change.detailsChanged}<span class="mark">Details changed</span>{/if}
							{#if words && (words.added || words.removed)}
								<span class="words">
									<span class="visually-hidden"
										>{number(words.removed)} words removed, {number(words.added)} words added</span
									>
									<span aria-hidden="true">
										{#if words.removed}<span class="minus">−{number(words.removed)}</span>{/if}
										{#if words.added}<span class="plus">+{number(words.added)}</span>{/if}
									</span>
								</span>
							{:else if l.change.textChanged}
								<span class="words">{words ? 'Formatting' : '…'}</span>
							{/if}
						</span>
					</button>
				{:else}
					<span class="where">{l.name}</span>
				{/if}
			</li>
		{/each}
	</ul>
	{#if unchanged}
		<p class="hint">{sections(unchanged)} didn't change.</p>
	{/if}
{/if}

<style>
	ul {
		display: grid;
		gap: 2px;
		max-width: 760px;
		margin: 0 auto;
		padding: 0;
		list-style: none;
	}
	li {
		padding-left: calc(var(--depth) * var(--space-4));
		content-visibility: auto;
		contain-intrinsic-height: auto 40px;
	}
	button,
	.where {
		display: flex;
		align-items: center;
		width: 100%;
		min-height: max(var(--tap-min), 38px);
		padding: var(--space-1) var(--space-3);
	}
	button {
		flex-wrap: wrap;
		justify-content: space-between;
		gap: var(--space-1) var(--space-3);
		border: none;
		border-radius: var(--radius-md);
		background: none;
		color: var(--text-primary);
		text-align: left;
		cursor: pointer;
	}
	button:hover {
		background: var(--surface-2);
	}
	button:focus-visible {
		outline-offset: -2px;
	}
	.where {
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	.name {
		min-width: 0;
		font-size: var(--text-md);
		font-weight: 550;
		overflow-wrap: anywhere;
	}
	.gone {
		color: var(--text-secondary);
		text-decoration: line-through;
	}
	.marks {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-1) var(--space-2);
	}
	.mark {
		padding: 2px var(--space-2);
		border-radius: var(--radius-full);
		background: var(--surface-2);
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 550;
		overflow-wrap: anywhere;
	}
	button:hover .mark {
		background: var(--surface-0);
	}
	.mark.added,
	button:hover .mark.added {
		background: var(--hist-added-bg);
		color: var(--hist-added);
	}
	.mark.removed,
	button:hover .mark.removed {
		background: var(--hist-removed-bg);
		color: var(--hist-removed);
	}
	.words {
		min-width: 76px;
		color: var(--text-secondary);
		font-size: var(--text-sm);
		font-variant-numeric: tabular-nums;
		text-align: right;
	}
	.minus {
		color: var(--hist-removed);
	}
	.plus {
		color: var(--hist-added);
	}
	.hint {
		max-width: 760px;
		margin: var(--space-4) auto 0;
		padding: 0 var(--space-3);
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	@media (max-width: 720px) {
		li {
			padding-left: calc(var(--depth) * var(--space-2));
		}
	}
</style>
