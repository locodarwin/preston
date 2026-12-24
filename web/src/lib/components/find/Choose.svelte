<script lang="ts">
	// One of several, for a filter of search: a field to find it by, and the list under it.
	import Check from '@lucide/svelte/icons/check';
	import { tick, type Component } from 'svelte';
	import { announce } from '../../announce.svelte';
	import { score } from '../../search';
	import Beside from './Beside.svelte';

	interface Choice {
		id: string;
		name: string;
	}
	interface Props {
		/** What is chosen: "Subnotebook". */
		label: string;
		choices: Choice[];
		/** The one chosen now. */
		chosen: string;
		icon: Component;
		by: Element | null;
		onpick: (id: string) => void;
		onclose: () => void;
	}
	let { label, choices, chosen, icon: Icon, by, onpick, onclose }: Props = $props();
	const uid = $props.id();

	let words = $state('');
	const q = $derived(words.trim().replace(/^#/, '').toLowerCase());
	const found = $derived(
		q
			? choices
					.map((c) => ({ c, s: score(c.name.replace(/^#/, ''), q) }))
					.filter((x) => x.s > 0)
					.sort((a, b) => b.s - a.s)
					.map((x) => x.c)
			: choices
	);
	let active = $state(0);
	$effect(() => {
		active = q
			? 0
			: Math.max(
					0,
					choices.findIndex((c) => c.id === chosen)
				);
		if (q) announce(`${found.length} found`, 500);
	});
	const pick = (c: Choice | undefined) => {
		if (!c) return;
		onpick(c.id);
		onclose();
	};
	function keys(e: KeyboardEvent) {
		const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
		if (step) {
			e.preventDefault();
			active = Math.max(0, Math.min(found.length - 1, active + step));
			void tick().then(() =>
				document.getElementById(`${uid}-${active}`)?.scrollIntoView({ block: 'nearest' })
			);
		} else if (e.key === 'Enter' && !e.isComposing) {
			e.preventDefault();
			pick(found[active]);
		}
	}
</script>

<Beside {label} {by} {onclose}>
	<input
		type="text"
		inputmode="search"
		autocomplete="off"
		maxlength="200"
		aria-label={`Find a ${label.toLowerCase()}`}
		placeholder={`Find a ${label.toLowerCase()}`}
		role="combobox"
		aria-expanded="true"
		aria-controls="{uid}-list"
		aria-autocomplete="list"
		aria-activedescendant={found[active] ? `${uid}-${active}` : undefined}
		bind:value={words}
		onkeydown={keys}
	/>
	<ul id="{uid}-list" role="listbox" aria-label={label}>
		{#each found as c, i (c.id)}
			<!-- The field has the keys. -->
			<!-- svelte-ignore a11y_click_events_have_key_events -->
			<li
				id="{uid}-{i}"
				role="option"
				aria-selected={i === active}
				onclick={() => pick(c)}
				onpointermove={() => (active = i)}
			>
				<Icon size={16} />
				<span>{c.name}</span>
				{#if c.id === chosen}<span class="now"
						><Check size={16} /><span class="visually-hidden">, chosen</span></span
					>{/if}
			</li>
		{/each}
	</ul>
	{#if !found.length}<p>Nothing is called that.</p>{/if}
</Beside>

<style>
	input {
		width: 100%;
		min-width: 0;
		height: calc(32px * var(--control-scale));
		padding: 0 var(--space-2);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--input-radius);
		background: var(--input-bg);
		color: var(--input-text);
	}
	ul {
		max-height: min(264px, 45vh);
		margin: 0;
		padding: 0;
		overflow-y: auto;
		list-style: none;
	}
	li {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-height: 34px;
		padding: 0 var(--space-2);
		border-radius: var(--radius-md);
		cursor: pointer;
	}
	li[aria-selected='true'] {
		background: var(--accent-soft);
	}
	li :global(svg) {
		flex: none;
	}
	li > span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.now {
		display: grid;
		flex: none;
		margin-left: auto;
	}
	p {
		margin: 0;
		padding: var(--space-1) var(--space-2) var(--space-2);
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	@media (max-width: 720px) {
		input {
			height: var(--touch-target);
			font-size: var(--text-lg);
		}
		li {
			min-height: 48px;
			font-size: var(--text-lg);
		}
	}
</style>
