<script lang="ts">
	// Find and replace over the book: what to find and where, every match with
	// some of its line, and Replace for those that stay ticked.
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import ChevronUp from '@lucide/svelte/icons/chevron-up';
	import X from '@lucide/svelte/icons/x';
	import { tick } from 'svelte';
	import { announce } from '../announce.svelte';
	import { LISTED, type Finder, type Match, type Scope } from './find.svelte';

	interface Props {
		finder: Finder;
		onclose: () => void;
	}
	let { finder, onclose }: Props = $props();
	const { book } = $derived(finder);

	let panel = $state<HTMLElement>();
	let field = $state<HTMLInputElement>();
	export function focus() {
		field?.focus();
		field?.select();
	}
	$effect(() => {
		focus();
	});

	const SCOPES: { id: Scope; label: string }[] = [
		{ id: 'section', label: 'This scene' },
		{ id: 'chapter', label: 'This chapter' },
		{ id: 'book', label: 'Whole book' }
	];
	const many = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'match' : 'matches'}`;

	const status = $derived.by(() => {
		if (finder.problem) return finder.problem;
		if (!finder.query.text) return '';
		if (finder.busy) return 'Searching…';
		if (!finder.found.length) return 'No matches';
		return finder.current >= 0
			? `${(finder.current + 1).toLocaleString()} of ${many(finder.found.length)}`
			: many(finder.found.length);
	});

	/** The listed matches, under the chapter each is in. */
	const groups = $derived.by(() => {
		const out: { name: string; matches: { m: Match; i: number }[] }[] = [];
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- used here and thrown away
		const names = new Map<string, string>();
		let name = '';
		for (const p of book.placed()) {
			if (p.row.kind !== 'scene') {
				const row = book.rows().find((r) => r.headings.some((h) => h.id === p.row.id));
				const h = row?.headings.find((x) => x.id === p.row.id);
				name = [h?.label, h?.title].filter(Boolean).join(': ') || 'Untitled';
			}
			names.set(p.row.id, name || 'Scenes');
		}
		finder.found.slice(0, LISTED).forEach((m, i) => {
			const n = names.get(m.sectionId) ?? '';
			const last = out.at(-1);
			if (last?.name === n) last.matches.push({ m, i });
			else out.push({ name: n, matches: [{ m, i }] });
		});
		return out;
	});

	function set(change: Partial<typeof finder.query>) {
		finder.query = { ...finder.query, ...change };
		finder.searchSoon();
	}
	async function replaceOne() {
		await finder.replaceOne();
		await keepFocus();
	}
	async function replaceAll() {
		const n = await finder.replaceAll();
		announce(`Replaced ${many(n)}.`);
		await keepFocus();
	}
	/**
	 * With nothing left to replace, the button pressed is off or gone. The focus
	 * goes to the panel and not to a field in it, where Undo would be the field's.
	 */
	async function keepFocus() {
		await tick();
		const at = document.activeElement;
		if (!at || at === document.body || at.matches(':disabled')) panel?.focus();
	}
	function keys(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			onclose();
		}
	}
</script>

<!-- Escape closes it from anywhere in it. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
	bind:this={panel}
	class="find"
	role="search"
	aria-label="Find and replace"
	onkeydown={keys}
	tabindex="-1"
>
	<div class="row">
		<input
			bind:this={field}
			type="text"
			aria-label="Find"
			placeholder="Find"
			value={finder.query.text}
			aria-invalid={!!finder.problem}
			oninput={(e) => set({ text: e.currentTarget.value })}
			onkeydown={(e) => {
				if (e.key !== 'Enter' || e.isComposing) return;
				e.preventDefault();
				finder.next(e.shiftKey ? -1 : 1);
			}}
		/>
		<button aria-label="Previous match" title="Previous match" onclick={() => finder.next(-1)}>
			<ChevronUp size={16} />
		</button>
		<button aria-label="Next match" title="Next match" onclick={() => finder.next(1)}>
			<ChevronDown size={16} />
		</button>
		<button aria-label="Close" title="Close" onclick={onclose}><X size={16} /></button>
	</div>
	{#if !book.readOnly}
		<div class="row">
			<input
				type="text"
				aria-label="Replace with"
				placeholder="Replace with"
				bind:value={finder.replacement}
				oninput={() => finder.query.pattern && finder.searchSoon()}
			/>
			<button class="text" disabled={finder.current < 0} onclick={replaceOne}> Replace </button>
		</div>
	{/if}
	<div class="row options">
		<label
			><input
				type="checkbox"
				checked={finder.query.matchCase}
				onchange={(e) => set({ matchCase: e.currentTarget.checked })}
			/> Match case</label
		>
		<label
			><input
				type="checkbox"
				checked={finder.query.wholeWord}
				onchange={(e) => set({ wholeWord: e.currentTarget.checked })}
			/> Whole words</label
		>
		<label
			><input
				type="checkbox"
				checked={finder.query.pattern}
				onchange={(e) => set({ pattern: e.currentTarget.checked })}
			/> Pattern</label
		>
	</div>
	<div class="row scopes" role="radiogroup" aria-label="Where to look">
		{#each SCOPES as s (s.id)}
			<label class:on={finder.scope === s.id}>
				<input
					type="radio"
					class="visually-hidden"
					name="scope"
					checked={finder.scope === s.id}
					onchange={() => {
						finder.scope = s.id;
						finder.searchSoon(0);
					}}
				/>
				{s.label}
			</label>
		{/each}
	</div>
	<p class="status" class:problem={finder.problem} role="status">{status}</p>

	{#if finder.found.length}
		<div class="list">
			{#each groups as g, k (k)}
				<h3>{g.name}</h3>
				<ul>
					{#each g.matches as { m, i } (m.key)}
						<li class:current={i === finder.current}>
							{#if !book.readOnly}
								<input
									type="checkbox"
									aria-label={`Replace “${m.snippet.match}” in “${m.snippet.before}${m.snippet.match}${m.snippet.after}”`}
									checked={!finder.left.has(m.key)}
									onchange={() => finder.toggle(m.key)}
								/>
							{/if}
							<button class="line" onclick={() => finder.show(i)}>
								{m.snippet.before}<mark>{m.snippet.match}</mark>{m.snippet.after}
							</button>
						</li>
					{/each}
				</ul>
			{/each}
			{#if finder.found.length > LISTED}
				<p class="status">The first {LISTED} are listed. Replace covers all of them.</p>
			{/if}
		</div>
		{#if !book.readOnly}
			<div class="row foot">
				<button class="text" onclick={() => finder.all(finder.left.size > 0)}>
					{finder.left.size ? 'Select all' : 'Select none'}
				</button>
				<button class="text main" disabled={!finder.count} onclick={() => void replaceAll()}>
					Replace {finder.count.toLocaleString()}
				</button>
			</div>
		{/if}
	{/if}
</div>

<style>
	.find {
		display: flex;
		flex: none;
		flex-direction: column;
		gap: var(--space-2);
		width: min(340px, 100%);
		min-height: 0;
		padding: var(--space-3);
		border-left: var(--border-width) solid var(--border);
		background: var(--surface-1);
		font-size: var(--text-sm);
	}
	.row {
		display: flex;
		flex: none;
		align-items: center;
		gap: var(--space-1);
	}
	.options,
	.scopes {
		flex-wrap: wrap;
		gap: var(--space-1) var(--space-3);
	}
	.scopes {
		gap: var(--space-1);
	}
	.scopes label {
		padding: 2px var(--space-2);
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-full);
		cursor: pointer;
	}
	.scopes label.on {
		border-color: var(--accent);
		background: var(--accent-soft);
		color: var(--accent-text);
	}
	.scopes label:has(:focus-visible) {
		outline: 2px solid var(--focus-ring-color);
		outline-offset: 1px;
	}
	.options label {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		min-height: max(var(--tap-min), 24px);
	}
	input[type='text'] {
		flex: 1;
		min-width: 0;
		min-height: max(var(--tap-min), 32px);
		padding: 0 calc(var(--space-2) - 1px);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--radius-md);
		background: var(--surface-0);
		color: var(--text-primary);
		font-size: var(--text-md);
	}
	button {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: max(var(--tap-min), 28px);
		min-height: max(var(--tap-min), 28px);
		border: none;
		border-radius: var(--radius-sm);
		background: none;
		color: var(--text-primary);
		cursor: pointer;
	}
	button:hover {
		background: var(--surface-2);
	}
	button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	button.text {
		padding: 0 var(--space-3);
		border: var(--border-width) solid var(--border-control);
		border-radius: var(--radius-md);
	}
	.status {
		flex: none;
		min-height: 1.4em;
		margin: 0;
		color: var(--text-secondary);
	}
	.status.problem {
		color: var(--danger);
	}
	.list {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		contain: strict;
	}
	h3 {
		margin: var(--space-2) 0 var(--space-1);
		font-size: var(--text-xs);
		font-weight: 600;
		color: var(--text-secondary);
	}
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		display: flex;
		align-items: flex-start;
		gap: var(--space-1);
		border-radius: var(--radius-sm);
	}
	li input {
		flex: none;
		margin-top: 7px;
	}
	li.current {
		background: var(--accent-soft);
	}
	button.line {
		display: block;
		flex: 1;
		padding: 4px var(--space-1);
		text-align: start;
		line-height: 1.4;
	}
	mark {
		background: var(--highlight-yellow);
		color: var(--highlight-text);
	}
	.foot {
		justify-content: flex-end;
	}
</style>
