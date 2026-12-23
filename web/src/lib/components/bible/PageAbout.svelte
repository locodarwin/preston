<script lang="ts">
	// What a page says of its subject beside its text: other names and
	// fields, a row for each. A page with none of them shows nothing here.
	import Ellipsis from '@lucide/svelte/icons/ellipsis';
	import type { MenuItem } from '../../contextMenu.svelte';
	import { engine } from '../../sync/engine.svelte';
	import type { Page, PageField } from '../../sync/entities';
	import { deletePageField, moveField, renameField } from '../../sync/pages';
	import SheetButton from '../SheetButton.svelte';
	import FieldValue from './FieldValue.svelte';
	import NameField from './NameField.svelte';
	import PageNames from './PageNames.svelte';

	interface Props {
		ws: string;
		page: Page;
		locked: boolean;
		/** Whether the row of names shows with none in it, ready for one. */
		naming: boolean;
		phone: boolean;
	}
	let { ws, page, locked, naming, phone }: Props = $props();

	const replica = $derived(engine.replica(ws));
	const template = $derived(replica?.template(page.templateId));
	const fields = $derived(replica?.pageFields(page.id) ?? []);
	const named = $derived(
		naming || page.aliases.length > 0 || page.recognized !== null || !!template?.recognized
	);
	const choicesOf = (f: PageField) => template?.fields.find((t) => t.id === f.fieldId)?.choices;

	let renaming = $state<PageField | null>(null);
	function actions(f: PageField, at: number): MenuItem[] {
		return [
			{ id: 'rename', label: 'Rename', run: () => (renaming = f) },
			...(at > 0
				? [{ id: 'up', label: 'Move up', run: () => moveField(ws, page.id, f.id, -1) }]
				: []),
			...(at < fields.length - 1
				? [{ id: 'down', label: 'Move down', run: () => moveField(ws, page.id, f.id, 1) }]
				: []),
			'separator',
			{
				id: 'remove',
				label: 'Remove from this page',
				danger: true,
				run: () =>
					import('../../menus').then((m) =>
						m.tracked(`Removed ${f.name} from this page`, () => deletePageField(ws, f.id))
					)
			}
		];
	}
</script>

{#if named || fields.length}
	<div class="about" role="group" aria-label="Details">
		{#if named}
			<div class="row wide">
				<span class="label">Also called</span>
				<div class="value"><PageNames {ws} {page} {locked} focus={naming} /></div>
			</div>
		{/if}
		{#each fields as f, i (f.id)}
			<div class="row" class:wide={f.kind === 'long_text' || f.kind === 'picture'}>
				<span class="label" aria-hidden="true">{f.name}</span>
				<div class="value">
					<FieldValue {ws} field={f} choices={choicesOf(f)} {locked} />
				</div>
				{#if !locked}
					<SheetButton
						class="more"
						label={`More for ${f.name}`}
						title="More"
						sheet={phone}
						menu={() => ({ name: f.name, kind: 'field actions', items: actions(f, i) })}
						><Ellipsis size={15} /></SheetButton
					>
				{/if}
			</div>
		{/each}
	</div>
{/if}
{#if renaming}
	{@const f = renaming}
	<NameField
		title="Rename the field"
		label="Name"
		value={f.name}
		action="Rename"
		onclose={() => (renaming = null)}
		onname={(name) => void renameField(ws, f.id, name)}
	/>
{/if}

<style>
	.about {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));
		gap: 0 var(--space-5);
		margin-bottom: var(--space-4);
		font-size: var(--text-md);
	}
	.row {
		display: grid;
		grid-template-columns: 110px minmax(0, 1fr) auto;
		align-items: start;
		border-bottom: var(--border-width) solid var(--border);
	}
	.wide {
		grid-column: 1 / -1;
	}
	.label {
		padding: calc(var(--space-1) + 3px) 0;
		overflow-wrap: anywhere;
		color: var(--text-secondary);
	}
	.row :global(.more) {
		display: grid;
		place-items: center;
		width: max(var(--tap-min), 28px);
		height: max(var(--tap-min), 28px);
		margin-top: 1px;
		padding: 0;
		border: none;
		border-radius: var(--radius-md);
		background: none;
		color: var(--text-secondary);
		cursor: pointer;
	}
	.row :global(.more:hover) {
		background: var(--surface-2);
	}
	/* Out of the way until the row is pointed at or the button has focus. */
	@media (hover: hover) {
		.row:not(:hover) :global(.more:not(:focus-visible, .menu-lit)) {
			opacity: 0;
		}
	}
	@media (max-width: 720px) {
		.row {
			grid-template-columns: 92px minmax(0, 1fr) auto;
			align-items: center;
		}
		.row.wide {
			align-items: start;
		}
		.wide .label {
			padding-top: var(--space-3);
		}
	}
</style>
