<script lang="ts">
	// The notebook's templates: what a new note can start with. Each opens to
	// be changed.
	import Ellipsis from '@lucide/svelte/icons/ellipsis';
	import type { MenuItem } from '../../contextMenu.svelte';
	import { engine } from '../../sync/engine.svelte';
	import type { NoteTemplate } from '../../sync/entities';
	import { createTemplate, deleteTemplate, moveTemplate, notesByTemplate } from '../../sync/notes';
	import { toasts } from '../../toasts.svelte';
	import Button from '../Button.svelte';
	import SheetButton from '../SheetButton.svelte';
	import NameField from './NameField.svelte';

	interface Props {
		ws: string;
		heading: 'h1' | 'h2' | 'h3';
		phone: boolean;
		onopen: (id: string) => void;
		onclose: () => void;
	}
	let { ws, heading, phone, onopen, onclose }: Props = $props();
	const replica = $derived(engine.replica(ws));
	const templates = $derived(replica?.templates() ?? []);
	const used = $derived(notesByTemplate(replica?.allNotes() ?? []));
	let naming = $state(false);

	const countOf = (t: NoteTemplate) => {
		const n = used.get(t.id)?.length ?? 0;
		return n === 1 ? '1 note' : `${n} notes`;
	};
	function actions(t: NoteTemplate, at: number): MenuItem[] {
		return [
			{ id: 'open', label: 'Edit', run: () => onopen(t.id) },
			...(at ? [{ id: 'up', label: 'Move up', run: () => moveTemplate(ws, t.id, -1) }] : []),
			...(at < templates.length - 1
				? [{ id: 'down', label: 'Move down', run: () => moveTemplate(ws, t.id, 1) }]
				: []),
			'separator',
			{
				id: 'delete',
				label: 'Delete',
				danger: true,
				run: () =>
					import('../../menus').then((m) =>
						m.tracked(`Deleted the ${t.name} template. Its notes keep what they have.`, () =>
							deleteTemplate(ws, t.id)
						)
					)
			}
		];
	}
	async function make(name: string) {
		try {
			onopen(await createTemplate(ws, name));
		} catch {
			toasts.error('The template could not be made.');
		}
	}
</script>

<div class="templates">
	<div class="head">
		<svelte:element this={heading}>Templates</svelte:element>
		<Button onclick={onclose}>Back to the notes</Button>
		{#if templates.length < 200}
			<Button variant="primary" onclick={() => (naming = true)}>New template</Button>
		{/if}
	</div>
	<p>
		A new note can start with a template's fields and headings. Every subnotebook has the same ones.
	</p>
	<ul>
		{#each templates as t, i (t.id)}
			<li>
				<span class="dot" style:background="var(--palette-{t.color})"></span>
				<button type="button" class="name" onclick={() => onopen(t.id)}>{t.name}</button>
				<span class="count">{countOf(t)}</span>
				<SheetButton
					class="more"
					label={`More for ${t.name}`}
					title="More"
					sheet={phone}
					menu={() => ({ name: t.name, kind: 'template actions', items: actions(t, i) })}
					><Ellipsis size={16} /></SheetButton
				>
			</li>
		{:else}
			<li class="none">No templates. A note can always start blank.</li>
		{/each}
	</ul>
</div>
{#if naming}
	<NameField
		title="New template"
		label="Name"
		value=""
		action="Create template"
		onclose={() => (naming = false)}
		onname={(name) => void make(name)}
	/>
{/if}

<style>
	.templates {
		display: grid;
		align-content: start;
		gap: var(--space-4);
		max-width: 720px;
		padding: var(--space-6);
	}
	.head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
	}
	.head > :global(:first-child) {
		flex: 1;
		font-size: var(--text-2xl);
	}
	p {
		margin: 0;
		color: var(--text-secondary);
	}
	ul {
		margin: 0;
		padding: 0;
		border-top: var(--border-width) solid var(--border);
		list-style: none;
	}
	li {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: 44px;
		border-bottom: var(--border-width) solid var(--border);
	}
	.dot {
		flex: none;
		width: 10px;
		height: 10px;
		border-radius: var(--radius-full);
	}
	.name {
		flex: 1;
		min-width: 0;
		min-height: 44px;
		padding: 0;
		border: none;
		background: none;
		color: var(--text-primary);
		overflow-wrap: anywhere;
		font: inherit;
		text-align: left;
		cursor: pointer;
	}
	.name:hover {
		text-decoration: underline;
	}
	.count,
	.none {
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	li :global(.more) {
		display: grid;
		place-items: center;
		width: max(var(--tap-min), 32px);
		height: max(var(--tap-min), 32px);
		padding: 0;
		border: none;
		border-radius: var(--radius-md);
		background: none;
		color: var(--text-secondary);
		cursor: pointer;
	}
	li :global(.more:hover) {
		background: var(--surface-2);
	}
	@media (max-width: 720px) {
		.templates {
			padding: var(--space-4);
		}
	}
</style>
