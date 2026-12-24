<script lang="ts">
	// The tags there are, each with those inside it under it, and how many notes have them.
	// One Tab stop, as other lists: the arrows walk it.
	import Tag from '@lucide/svelte/icons/tag';
	import { tick } from 'svelte';
	import { announce } from '../../announce.svelte';
	import { Growing } from '../../growing.svelte';
	import { tagHref } from '../../notes';
	import { score } from '../../search';
	import { engine } from '../../sync/engine.svelte';
	import { tagKey } from '../../tags';
	import { cleanTag, inTree } from '../../tagWords';
	import EmptyState from '../EmptyState.svelte';

	let { ws }: { ws: string } = $props();

	const all = $derived(inTree(engine.replica(ws)?.tags().values() ?? []));
	let words = $state('');
	const found = $derived.by(() => {
		const q = tagKey(cleanTag(words));
		if (!q) return words.trim() ? [] : null;
		return all
			.map((t) => ({ t, s: score(t.key, q) }))
			.filter((f) => f.s > 0)
			.sort((a, b) => b.s - a.s)
			.map((f) => f.t);
	});
	const rows = $derived(found ?? all);
	const count = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'note' : 'notes'}`;
	const growing = new Growing(() => rows.length);
	$effect(() => {
		if (found) announce(`${found.length} ${found.length === 1 ? 'tag' : 'tags'} found`, 500);
	});

	let list = $state<HTMLElement>();
	let focused = $state('');
	const at = $derived(
		Math.max(
			0,
			rows.findIndex((t) => t.key === focused)
		)
	);
	async function keys(e: KeyboardEvent) {
		if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
		const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1 }[e.key];
		if (to === undefined) return;
		e.preventDefault();
		const i = Math.max(0, Math.min(rows.length - 1, to));
		focused = rows[i].key;
		if (i >= growing.limit) growing.limit = i + 1;
		await tick();
		const link = list?.querySelectorAll<HTMLElement>('a')[i];
		link?.focus();
		link?.scrollIntoView({ block: 'nearest' });
	}
</script>

<header class="page"><h1>Tags</h1></header>
{#if all.length}
	<div class="find">
		<input
			type="search"
			autocomplete="off"
			placeholder="Find a tag"
			aria-label="Find a tag"
			bind:value={words}
		/>
	</div>
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<ul aria-label="Tags" bind:this={list} onkeydown={keys}>
		{#each rows.slice(0, growing.limit) as t, i (t.key)}
			{@const parts = t.tag.split('/')}
			{@const deep = found ? 0 : Math.min(parts.length - 1, 6)}
			<li>
				<!-- eslint-disable svelte/no-navigation-without-resolve -- tagHref resolves it -->
				<a
					aria-label={`${t.tag}, ${count(t.notes)}`}
					href={tagHref(t.tag)}
					tabindex={i === at ? 0 : -1}
					onfocus={() => (focused = t.key)}
				>
					{#if deep}<span class="in" style:width={`${deep * 1.5}rem`}></span>{/if}
					<Tag size={14} />
					<span class="name">{found ? t.tag : parts.at(-1)}</span>
					<span class="count">{count(t.notes)}</span>
				</a>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			</li>
		{:else}
			<li class="none">No tag is called that.</li>
		{/each}
	</ul>
	<div use:growing.more></div>
{:else}
	<EmptyState
		title="No tags yet"
		hint="Put one on a note with + Tag under its title. A tag gathers notes from all over."
	/>
{/if}

<style>
	.find {
		padding: var(--space-3) var(--space-5) var(--space-2);
	}
	input {
		width: min(320px, 100%);
		min-height: max(var(--tap-min), 32px);
		padding: 0 var(--space-3);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--input-radius);
		background: var(--input-bg);
		color: var(--input-text);
	}
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	a {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: max(var(--tap-min), var(--row-height));
		padding: var(--pad-y) var(--space-5);
		border-bottom: var(--border-width) solid var(--row-divider);
	}
	a:hover {
		background: var(--row-hover-bg);
	}
	a:focus-visible {
		outline-offset: -2px;
	}
	a > :global(svg) {
		flex: none;
		color: var(--text-secondary);
	}
	.in {
		flex: none;
		margin-right: calc(-1 * var(--space-3));
	}
	.name {
		flex: 1;
		min-width: 0;
		font-weight: 550;
		overflow-wrap: anywhere;
	}
	.count,
	.none {
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	.none {
		padding: var(--space-3) var(--space-5);
	}
	@media (max-width: 720px) {
		.find {
			padding: var(--space-3) var(--space-4) var(--space-2);
		}
		input {
			width: 100%;
			min-height: var(--touch-target);
		}
		a {
			padding: var(--pad-y) var(--space-4);
		}
	}
</style>
