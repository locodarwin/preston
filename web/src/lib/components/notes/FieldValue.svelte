<script lang="ts">
	// What one field of a note holds, to read and to change in place, by its
	// kind: a line, some text, a number, a date in words, one of its
	// choices, another note, or a picture.
	import { untrack } from 'svelte';
	import { attachmentOf, fileUrl } from '../../attachmentUrl';
	import { noteHref, noteTitle } from '../../notes';
	import { engine } from '../../sync/engine.svelte';
	import type { NoteField } from '../../sync/entities';
	import { setFieldValue } from '../../sync/notes';
	import Button from '../Button.svelte';
	import type { Stretch } from '../../mergeWords';
	import { Draft } from './draft.svelte';
	import { part } from '../../part';

	interface Props {
		ws: string;
		field: NoteField;
		/** What a choice offers, from its template. */
		choices?: string[];
		locked: boolean;
	}
	let { ws, field, choices = [], locked }: Props = $props();
	const uid = $props.id();

	const replica = $derived(engine.replica(ws));
	const save = (value: string) => void setFieldValue(ws, field.id, value);
	let wrong = $state('');
	const keep = (text: string, from: string, own: Stretch) => {
		const value = field.kind === 'long_text' ? text : text.trim();
		// As the server takes them (checkNoteField).
		if (field.kind === 'number' && value && !/^-?\d{1,30}(\.\d{1,30})?$/.test(value)) {
			wrong = 'Enter a number, such as 12 or 2.5. This is not saved yet.';
			return;
		}
		wrong = '';
		void setFieldValue(ws, field.id, value, {
			typing: true,
			from: { value: from },
			own: { value: own }
		});
	};
	// Two numbers or dates don't go together as words do: the one being typed stays.
	const isWords = untrack(() => field.kind === 'short_text' || field.kind === 'long_text');
	const isLine = untrack(() => field.kind === 'short_text');
	const draft = new Draft(keep, { words: isWords, short: isLine });
	$effect(() => {
		const stored = field.value;
		untrack(() => {
			if (!wrong) draft.follow(stored);
		});
	});
	$effect(() => () => draft.flush());

	const linked = $derived(
		field.kind === 'link' && field.value ? replica?.note(field.value) : undefined
	);
	const picture = $derived(
		field.kind === 'picture' && field.value
			? replica?.noteAttachments(field.noteId).find((a) => a.id === field.value)
			: undefined
	);
	let picking = $state(false);
</script>

{#if field.kind === 'long_text'}
	<textarea
		rows="1"
		maxlength="20000"
		aria-label={field.name}
		readonly={locked}
		value={draft.text}
		oninput={(e) => draft.typed(e.currentTarget.value)}
		onblur={() => draft.left()}
		{@attach draft.field}></textarea>
{:else if field.kind === 'choice' && choices.length}
	<select
		aria-label={field.name}
		disabled={locked}
		value={field.value}
		onchange={(e) => save(e.currentTarget.value)}
	>
		<option value=""></option>
		{#each choices as c (c)}<option>{c}</option>{/each}
		<!-- One its template no longer offers is still what the note says. -->
		{#if field.value && !choices.includes(field.value)}<option>{field.value}</option>{/if}
	</select>
{:else if field.kind === 'link'}
	<span class="link">
		{#if field.value}
			{#if linked && !linked.deletedAt}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- noteHref resolves it -->
				<a href={noteHref(linked)}>{noteTitle(linked)}</a>
			{:else}<span class="gone">{linked ? 'A note in the trash' : 'A note you cannot open'}</span
				>{/if}
		{/if}
		{#if !locked}
			<Button
				size="sm"
				variant="ghost"
				aria-label={`${field.value ? 'Change' : 'Choose a note for'} ${field.name}`}
				onclick={() => (picking = true)}>{field.value ? 'Change' : 'Choose a note'}</Button
			>
		{/if}
	</span>
	{#if picking}
		{#await part( () => import('./NotePicker.svelte'), () => (picking = false) ) then { default: NotePicker }}
			<NotePicker
				{ws}
				title={field.name}
				label="Find a note"
				except={(p) => p.id === field.noteId}
				clear={field.value ? 'Remove the link' : undefined}
				onpick={(picked) => save(picked?.note?.id ?? '')}
				onclose={() => (picking = false)}
			/>
		{/await}
	{/if}
{:else if field.kind === 'picture'}
	<span class="link">
		{#if picture}<img src={fileUrl(ws, picture.id)} alt={field.name} />{/if}
		{#if !locked}
			<Button
				size="sm"
				variant="ghost"
				aria-label={`${picture ? 'Change' : 'Choose a picture for'} ${field.name}`}
				onclick={() => (picking = true)}>{picture ? 'Change' : 'Choose a picture'}</Button
			>
			{#if picture}
				<Button
					size="sm"
					variant="ghost"
					aria-label={`Remove ${field.name}`}
					onclick={() => save('')}>Remove</Button
				>
			{/if}
		{/if}
	</span>
	{#if picking}
		{#await part( () => import('../doc/ImagePicker.svelte'), () => (picking = false) ) then { default: ImagePicker }}
			<ImagePicker
				{ws}
				noteId={field.noteId}
				bind:open={picking}
				picture
				onpick={(images) => save(attachmentOf(images[0]?.src ?? '')?.id ?? field.value)}
			/>
		{/await}
	{/if}
{:else}
	<input
		type="text"
		autocomplete="off"
		inputmode={field.kind === 'number' ? 'decimal' : undefined}
		maxlength="500"
		aria-label={field.name}
		aria-invalid={wrong ? 'true' : undefined}
		aria-describedby={wrong ? `${uid}-wrong` : undefined}
		readonly={locked}
		value={draft.text}
		oninput={(e) => draft.typed(e.currentTarget.value)}
		onblur={() => draft.left()}
		{@attach draft.field}
	/>
	{#if wrong}<p class="wrong" id="{uid}-wrong" role="alert">{wrong}</p>{/if}
{/if}

<style>
	input,
	textarea,
	select {
		display: block;
		width: 100%;
		min-height: max(var(--tap-min), 30px);
		padding: var(--space-1) var(--space-2);
		border: var(--border-width) solid transparent;
		border-radius: var(--radius-sm);
		background: none;
		color: var(--text-primary);
		font: inherit;
	}
	textarea {
		field-sizing: content;
		line-height: 1.5;
		resize: vertical;
	}
	/* It grows with what is typed, where the browser can do that. */
	@supports (field-sizing: content) {
		textarea {
			resize: none;
		}
	}
	:is(input, textarea, select):hover:not(:read-only, :disabled) {
		border-color: var(--border);
	}
	:is(input, textarea, select):focus-visible {
		border-color: var(--accent);
		background: var(--input-bg);
		outline: none;
	}
	select:disabled {
		opacity: 1;
		appearance: none;
	}
	.link {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		min-height: max(var(--tap-min), 30px);
		padding: 0 var(--space-2);
	}
	a {
		display: inline-flex;
		align-items: center;
		color: var(--accent-text);
		text-decoration: underline;
	}
	.gone {
		color: var(--text-secondary);
	}
	img {
		max-width: 160px;
		max-height: 120px;
		border-radius: var(--radius-sm);
	}
	.wrong {
		margin: 0;
		padding: 0 var(--space-2);
		color: var(--danger);
		font-size: var(--text-xs);
	}
</style>
