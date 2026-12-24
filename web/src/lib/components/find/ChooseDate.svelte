<script lang="ts">
	// When a note was changed or made, for a filter of search: today, this week, this
	// month, or from one day to another. What is chosen counts at once.
	import type { Filter } from '../../find/match';
	import { dayOf } from '../../find/days';
	import Button from '../Button.svelte';
	import Beside from './Beside.svelte';

	type DateFilter = Extract<Filter, { kind: 'date' }>;
	interface Props {
		filter: DateFilter | undefined;
		by: Element | null;
		onpick: (filter: DateFilter | undefined) => void;
		onclose: () => void;
	}
	let { filter, by, onpick, onclose }: Props = $props();
	const uid = $props.id();

	const on = $derived(filter?.on ?? 'changed');
	let kind = $state<DateFilter['on']>();
	const about = $derived(kind ?? on);
	const when = $derived(filter ? (filter.when ?? 'days') : 'any');
	const WHEN = [
		['any', 'Any time'],
		['today', 'Today'],
		['week', 'This week'],
		['month', 'This month'],
		['days', 'From one day to another']
	] as const;

	function pick(what: (typeof WHEN)[number][0]) {
		if (what === 'any') onpick(undefined);
		else if (what === 'days') days(dayOf(new Date()), null);
		else onpick({ kind: 'date', on: about, when: what });
	}
	const days = (from: string | null, to: string | null) =>
		onpick({ kind: 'date', on: about, from: from || null, to: to || null });
	function turn(to: DateFilter['on']) {
		kind = to;
		if (filter) onpick({ ...filter, on: to });
	}
</script>

<Beside label="Date" {by} {onclose}>
	<fieldset class="which">
		<legend class="visually-hidden">Which date</legend>
		{#each [['changed', 'Changed'], ['made', 'Made']] as const as [value, name] (value)}
			<label class:on={about === value}>
				<input
					type="radio"
					name="{uid}-on"
					class="visually-hidden"
					{value}
					checked={about === value}
					onchange={() => turn(value)}
				/>{name}
			</label>
		{/each}
	</fieldset>
	<fieldset>
		<legend class="visually-hidden">When</legend>
		{#each WHEN as [value, name] (value)}
			<label class="row">
				<input
					type="radio"
					name="{uid}-when"
					{value}
					checked={when === value}
					onchange={() => pick(value)}
				/>{name}
			</label>
		{/each}
	</fieldset>
	{#if filter && !filter.when}
		<div class="days">
			<label
				>From <input
					type="date"
					value={filter.from ?? ''}
					max={filter.to ?? undefined}
					onchange={(e) => days(e.currentTarget.value, filter.to ?? null)}
				/></label
			>
			<label
				>To <input
					type="date"
					value={filter.to ?? ''}
					min={filter.from ?? undefined}
					onchange={(e) => days(filter.from ?? null, e.currentTarget.value)}
				/></label
			>
		</div>
	{/if}
	<div class="foot"><Button size="sm" onclick={onclose}>Done</Button></div>
</Beside>

<style>
	fieldset {
		display: grid;
		margin: 0;
		padding: 0;
		border: none;
	}
	.which {
		grid-auto-flow: column;
		grid-auto-columns: 1fr;
		gap: 2px;
		padding: 2px;
		border-radius: var(--radius-md);
		background: var(--surface-2);
	}
	.which label {
		display: grid;
		place-items: center;
		min-height: max(var(--tap-min), 26px);
		border-radius: var(--radius-sm);
		color: var(--text-secondary);
		font-size: var(--text-sm);
		font-weight: 550;
		cursor: pointer;
	}
	.which .on {
		background: var(--surface-0, var(--dialog-bg));
		color: var(--text-primary);
		box-shadow: var(--shadow-sm);
	}
	.which label:focus-within {
		outline: 2px solid var(--accent);
	}
	.row {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-height: 32px;
		padding: 0 var(--space-2);
		border-radius: var(--radius-md);
		cursor: pointer;
	}
	.days {
		display: grid;
		gap: var(--space-2);
		padding: 0 var(--space-2);
	}
	.days label {
		display: grid;
		grid-template-columns: 48px minmax(0, 1fr);
		align-items: center;
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	.days input {
		min-width: 0;
		height: calc(32px * var(--control-scale));
		padding: 0 var(--space-2);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--input-radius);
		background: var(--input-bg);
		color: var(--input-text);
	}
	.foot {
		display: flex;
		justify-content: flex-end;
	}
	@media (max-width: 720px) {
		.row {
			min-height: 48px;
			font-size: var(--text-lg);
		}
		.which label,
		.days input {
			min-height: var(--touch-target);
			font-size: var(--text-md);
		}
		.foot > :global(.button) {
			height: var(--touch-target);
			font-size: var(--text-md);
		}
	}
</style>
