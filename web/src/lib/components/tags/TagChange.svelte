<script lang="ts">
	// Asks how a tag is to change on every note: called something else, made one with
	// another, or taken off. Says beforehand how many notes and templates change, and how
	// many notes can't.
	import { untrack } from 'svelte';
	import { engine } from '../../sync/engine.svelte';
	import { howMany, planTagChange, type TagPlan } from '../../sync/tags';
	import { isInside } from '../../tags';
	import { cleanTag, inTree } from '../../tagWords';
	import Button from '../Button.svelte';
	import Modal from '../files/Modal.svelte';

	interface Props {
		ws: string;
		tag: string;
		how: 'rename' | 'merge' | 'off';
		onclose: () => void;
		onchange: (plan: TagPlan) => void;
	}
	let { ws, tag, how, onclose, onchange }: Props = $props();
	const uid = $props.id();

	const others = $derived(
		how === 'merge'
			? inTree(engine.replica(ws)?.tags().values() ?? []).filter((t) => !isInside(t.tag, tag))
			: []
	);
	const inside = $derived(
		[...(engine.replica(ws)?.tags().values() ?? [])].some(
			(t) => isInside(t.tag, tag) && t.tag.length > tag.length
		)
	);
	/** Starts as the tag, and is this person's from then on, whatever others make of it. */
	let words = $state(untrack(() => tag));
	let into = $state('');
	const to = $derived(how === 'rename' ? cleanTag(words) : into);
	const plan = $derived(planTagChange(ws, tag, to));
	const asked = $derived(how === 'off' || (!!to && to !== tag));
	/** Those it changes, in words. */
	const those = $derived(howMany(plan.changes.size, plan.templates.size));
	const ready = $derived(asked && !plan.wrong && !!those);

	let field = $state<HTMLInputElement | HTMLSelectElement>();
	$effect(() => {
		field?.focus();
		if (field instanceof HTMLInputElement) field.select();
	});
	function submit() {
		if (ready) onchange(plan);
		else field?.focus();
	}
	const title = $derived(
		{
			rename: `Rename #${tag}`,
			merge: `Merge #${tag} into another`,
			off: `Take #${tag} off all notes`
		}[how]
	);
</script>

<Modal {title} {onclose} onsubmit={submit} top={how !== 'off'}>
	{#if how === 'rename'}
		<label class="field">
			<span>New name</span>
			<input
				type="text"
				autocomplete="off"
				autocapitalize="none"
				spellcheck="false"
				maxlength="200"
				bind:this={field}
				bind:value={words}
				aria-invalid={asked && plan.wrong ? 'true' : undefined}
				aria-describedby="{uid}-what"
			/>
		</label>
	{:else if how === 'merge'}
		<label class="field">
			<span>Merge it into</span>
			<select bind:this={field} bind:value={into} aria-describedby="{uid}-what">
				<option value="" disabled>Choose a tag</option>
				{#each others as t (t.key)}<option value={t.tag}>{t.tag}</option>{/each}
			</select>
		</label>
	{/if}
	<div id="{uid}-what" class="what" aria-live="polite">
		{#if how === 'rename' && !to}
			<p>Type a name: letters, digits, - and _, with / for one inside another.</p>
		{:else if asked && plan.wrong}
			<p class="problem">{plan.wrong}</p>
		{:else if asked}
			{#if how === 'rename' && plan.to !== words.trim()}<p>It will be #{plan.to}.</p>{/if}
			{#if plan.merges && how === 'rename'}
				<p>There is a #{plan.to} already, so the two become one.</p>
			{/if}
			<p>
				{those
					? how === 'off'
						? `It comes off ${those}.`
						: `${those} will change.`
					: 'No note will change.'}
				{#if inside}{how === 'off'
						? 'The tags inside it come off too.'
						: 'The tags inside it go along.'}{/if}
				No note's text changes.
			</p>
			{#if plan.kept}
				<p>
					{howMany(plan.kept)} with it {plan.kept === 1 ? 'stays' : 'stay'} as before: locked, or only
					for you to read.
				</p>
			{/if}
		{/if}
	</div>
	{#snippet foot()}
		<Button onclick={onclose}>Cancel</Button>
		<Button type="submit" variant="primary" aria-disabled={!ready}
			>{how === 'off' ? 'Take off' : how === 'merge' || plan.merges ? 'Merge' : 'Rename'}</Button
		>
	{/snippet}
</Modal>

<style>
	.field {
		display: grid;
		gap: var(--space-1);
	}
	.field span {
		font-size: var(--text-sm);
		font-weight: 550;
	}
	input,
	select {
		width: 100%;
		min-width: 0;
		min-height: max(var(--tap-min), 34px);
		padding: 0 var(--space-3);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--radius-md);
		background: var(--input-bg);
		color: var(--input-text);
	}
	.what {
		display: grid;
		gap: var(--space-2);
		overflow-wrap: anywhere;
	}
	.problem {
		color: var(--danger) !important;
	}
</style>
