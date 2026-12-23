<script lang="ts">
	// A template: its name and color, its fields, and the text its notes start
	// with. Changing it changes no note. A new field is offered to the notes
	// that use the template already.
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import ChevronUp from '@lucide/svelte/icons/chevron-up';
	import X from '@lucide/svelte/icons/x';
	import { tick, untrack } from 'svelte';
	import { announce } from '../../announce.svelte';
	import { engine } from '../../sync/engine.svelte';
	import type { FieldKind, NoteTemplate, TemplateField } from '../../sync/entities';
	import { openText } from '../../sync/openTexts';
	import { addFieldToNotes, notesByTemplate, updateTemplate } from '../../sync/notes';
	import { PALETTE } from '../../theme/palette';
	import { toasts } from '../../toasts.svelte';
	import { uuid } from '../../uuid';
	import Button from '../Button.svelte';
	import { Draft } from './draft.svelte';
	import { KIND_LABELS } from './fieldKinds';

	interface Props {
		ws: string;
		template: NoteTemplate;
		heading: 'h1' | 'h2' | 'h3';
		onclose: () => void;
	}
	let { ws, template, heading, onclose }: Props = $props();
	/** The headings of its parts, one level under its own. */
	const part = $derived(heading === 'h1' ? 'h2' : 'h3');
	const uid = $props.id();
	const replica = $derived(engine.replica(ws));
	const notes = $derived(notesByTemplate(replica?.allNotes() ?? []).get(template.id) ?? []);

	const name = new Draft((text) => {
		if (text.trim()) void updateTemplate(ws, template.id, { name: text.trim() }, { typing: true });
	});
	$effect(() => {
		const stored = template.name;
		untrack(() => name.follow(stored));
	});
	$effect(() => () => name.flush());

	const save = (fields: TemplateField[]) => updateTemplate(ws, template.id, { fields });
	/** Saves the field being typed in, which is otherwise saved when it is left. */
	let typing: (() => void) | null = null;
	function left() {
		typing?.();
		typing = null;
	}
	$effect(() => openText({ save: left, leaving: true }));
	$effect(() => left);
	function rename(f: TemplateField, input: HTMLInputElement) {
		const typed = input.value.trim();
		if (!typed) input.value = f.name;
		else if (typed !== f.name)
			void save(template.fields.map((x) => (x.id === f.id ? { ...x, name: typed } : x)));
	}
	function setChoices(f: TemplateField, text: string) {
		const choices: string[] = [];
		for (const c of text.split(',').map((x) => x.replace(/\s+/g, ' ').trim().slice(0, 100)))
			if (c && !choices.includes(c)) choices.push(c);
		void save(
			template.fields.map((x) => (x.id === f.id ? { ...x, choices: choices.slice(0, 100) } : x))
		);
	}
	async function shift(at: number, by: -1 | 1) {
		const fields = [...template.fields];
		const [f] = fields.splice(at, 1);
		fields.splice(at + by, 0, f);
		await save(fields);
		announce(`Moved ${f.name} to ${at + by + 1} of ${fields.length}`);
	}
	function remove(f: TemplateField) {
		void import('../../menus').then((m) =>
			m.tracked(`Removed ${f.name}. Notes that have it keep it.`, () =>
				save(template.fields.filter((x) => x.id !== f.id))
			)
		);
	}

	let adding = $state(false);
	/** A field just added, which the notes there are could have too. */
	let offered = $state.raw<TemplateField | null>(null);
	let offer = $state<HTMLElement>();
	async function add({ name, kind }: { name: string; kind: FieldKind }) {
		const field: TemplateField = {
			id: uuid(),
			name,
			kind,
			...(kind === 'choice' ? { choices: [] } : {})
		};
		await save([...template.fields, field]);
		announce(`Added ${name}`);
		if (!notes.length) return;
		offered = field;
		await tick();
		offer?.scrollIntoView({ block: 'nearest' });
	}
	async function toAll() {
		const field = offered;
		if (!field) return;
		offered = null;
		const { done, undo } = engine.track(() =>
			addFieldToNotes(
				ws,
				field,
				notes.map((p) => p.id)
			)
		);
		await done;
		toasts.show(`Added ${field.name} to ${notes.length} ${notes.length === 1 ? 'note' : 'notes'}`, {
			onundo: () => void undo()
		});
	}
</script>

<div class="template">
	<div class="head">
		<svelte:element this={heading}>{template.name}</svelte:element>
		<Button onclick={onclose}>All templates</Button>
	</div>
	<p>
		New notes made from this template start with everything below. Any of it can be changed or
		deleted in the note.
	</p>
	<div class="basics">
		<label>
			<span>Name</span>
			<input
				type="text"
				maxlength="100"
				autocomplete="off"
				value={name.text}
				oninput={(e) => name.typed(e.currentTarget.value)}
				onblur={() => name.left()}
			/>
		</label>
		<fieldset>
			<legend>Color</legend>
			{#each PALETTE as c (c)}
				<label class="color" title={c}>
					<input
						type="radio"
						name="{uid}-color"
						checked={template.color === c}
						onchange={() => void updateTemplate(ws, template.id, { color: c })}
						aria-label={c}
					/>
					<span style:background="var(--palette-{c})"></span>
				</label>
			{/each}
		</fieldset>
	</div>

	<section aria-labelledby="{uid}-fields">
		<svelte:element this={part} id="{uid}-fields">Fields</svelte:element>
		{#if template.fields.length}
			<ol>
				{#each template.fields as f, i (f.id)}
					<li>
						<input
							type="text"
							maxlength="100"
							autocomplete="off"
							aria-label={`Name of field ${i + 1}`}
							value={f.name}
							oninput={({ currentTarget }) => (typing = () => rename(f, currentTarget))}
							onblur={left}
						/>
						<span class="kind">{KIND_LABELS[f.kind]}</span>
						<span class="tools">
							<button
								type="button"
								aria-label={`Move ${f.name} up`}
								title="Move up"
								disabled={i === 0}
								onclick={() => void shift(i, -1)}><ChevronUp size={16} /></button
							>
							<button
								type="button"
								aria-label={`Move ${f.name} down`}
								title="Move down"
								disabled={i === template.fields.length - 1}
								onclick={() => void shift(i, 1)}><ChevronDown size={16} /></button
							>
							<button
								type="button"
								aria-label={`Remove ${f.name}`}
								title="Remove"
								onclick={() => remove(f)}><X size={16} /></button
							>
						</span>
						{#if f.kind === 'choice'}
							<label class="choices">
								<span>Choices, with commas between</span>
								<input
									type="text"
									autocomplete="off"
									value={(f.choices ?? []).join(', ')}
									oninput={({ currentTarget }) =>
										(typing = () => setChoices(f, currentTarget.value))}
									onblur={left}
								/>
							</label>
						{/if}
					</li>
				{/each}
			</ol>
		{:else}
			<p>No fields. Notes can do without them.</p>
		{/if}
		{#if offered}
			<div class="offer" role="status" bind:this={offer}>
				<span
					>Add an empty {offered.name} to the {notes.length === 1
						? 'note that uses'
						: `${notes.length} notes that use`} this template? Nothing they say changes.</span
				>
				<Button size="sm" variant="primary" onclick={() => void toAll()}
					>{notes.length === 1 ? 'Add to it' : 'Add to all'}</Button
				>
				<Button size="sm" onclick={() => (offered = null)}>Not now</Button>
			</div>
		{/if}
		{#if template.fields.length < 100}
			<Button size="sm" onclick={() => (adding = true)}>Add a field</Button>
		{/if}
	</section>

	<section aria-labelledby="{uid}-text">
		<svelte:element this={part} id="{uid}-text">Text</svelte:element>
		{#await import('./TemplateText.svelte') then { default: TemplateText }}
			{#key template.id}
				<TemplateText
					label="Text notes start with"
					markdown={template.body}
					onchange={(body) => void updateTemplate(ws, template.id, { body }, { typing: true })}
				/>
			{/key}
		{/await}
	</section>
</div>
{#if adding}
	{#await import('./AddField.svelte') then { default: AddField }}
		<AddField
			kinds={Object.keys(KIND_LABELS) as FieldKind[]}
			onclose={() => (adding = false)}
			onadd={(f) => void add(f)}
		/>
	{/await}
{/if}

<style>
	.template {
		display: grid;
		align-content: start;
		justify-items: start;
		gap: var(--space-4);
		max-width: 760px;
		padding: var(--space-6);
	}
	.head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-3);
		width: 100%;
	}
	.head > :global(:first-child) {
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
		font-size: var(--text-2xl);
	}
	p {
		margin: 0;
		color: var(--text-secondary);
	}
	section {
		display: grid;
		justify-items: start;
		gap: var(--space-2);
		width: 100%;
	}
	section > :global(.text) {
		width: 100%;
	}
	section > :global(:is(h2, h3)) {
		font-size: var(--text-md);
	}
	.basics {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-4);
		width: 100%;
	}
	.basics > label {
		display: grid;
		flex: 1 1 220px;
		gap: var(--space-1);
	}
	.basics > label span,
	legend {
		padding: 0;
		font-size: var(--text-sm);
		font-weight: 550;
	}
	fieldset {
		display: flex;
		flex-wrap: wrap;
		gap: 2px;
		min-width: 0;
		margin: 0;
		padding: 0;
		border: none;
	}
	legend {
		margin-bottom: var(--space-1);
	}
	.color {
		position: relative;
		display: grid;
		place-items: center;
		width: max(var(--tap-min), 28px);
		height: max(var(--tap-min), 34px);
		cursor: pointer;
	}
	.color input {
		position: absolute;
		inset: 0;
		margin: 0;
		opacity: 0;
		cursor: pointer;
	}
	.color span {
		width: 18px;
		height: 18px;
		border-radius: var(--radius-full);
	}
	.color input:checked + span {
		box-shadow:
			0 0 0 2px var(--surface-0),
			0 0 0 4px var(--text-primary);
	}
	.color input:focus-visible + span {
		outline: 2px solid var(--accent);
		outline-offset: 5px;
	}
	input[type='text'] {
		width: 100%;
		min-height: max(var(--tap-min), 34px);
		padding: 0 var(--space-3);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--radius-md);
		background: var(--input-bg);
		color: var(--input-text);
	}
	ol {
		width: 100%;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 130px auto;
		align-items: center;
		gap: var(--space-1) var(--space-3);
		padding: var(--space-1) 0;
	}
	.kind,
	.choices span {
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	.choices {
		grid-column: 1 / -1;
		display: grid;
		gap: 2px;
		padding-left: var(--space-4);
	}
	.tools {
		display: flex;
	}
	.tools button {
		display: grid;
		place-items: center;
		width: max(var(--tap-min), 28px);
		height: max(var(--tap-min), 30px);
		padding: 0;
		border: none;
		border-radius: var(--radius-md);
		background: none;
		color: var(--text-secondary);
		cursor: pointer;
	}
	.tools button:hover:not(:disabled) {
		background: var(--surface-2);
		color: var(--text-primary);
	}
	.tools button:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.offer {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		width: 100%;
		padding: var(--space-3);
		border-radius: var(--radius-md);
		background: var(--accent-soft);
	}
	.offer span {
		flex: 1 1 240px;
	}
	@media (max-width: 720px) {
		.template {
			padding: var(--space-4);
		}
		li {
			grid-template-columns: minmax(0, 1fr) auto;
			padding: var(--space-2) 0;
			border-bottom: var(--border-width) solid var(--border);
		}
		.kind {
			grid-row: 2;
		}
		.choices {
			grid-row: 3;
			padding: 0;
		}
	}
</style>
