<script lang="ts">
	// Making a page: its title, which bible it goes in when the book shows more
	// than one, what it goes under, and what it starts from.
	// Blank is chosen until something else is, so a title and Enter is enough.
	import { untrack } from 'svelte';
	import FileText from '@lucide/svelte/icons/file-text';
	import { pageTitle, spaceName, usedIn } from '../../pages';
	import { engine } from '../../sync/engine.svelte';
	import type { Page, PageTemplate } from '../../sync/entities';
	import { createPage } from '../../sync/pages';
	import type { ShownSpace, SpacePlace } from '../../sync/spaces';
	import { toasts } from '../../toasts.svelte';
	import Button from '../Button.svelte';
	import Modal from '../files/Modal.svelte';
	import PageChoice, { type Picked } from './PageChoice.svelte';

	interface Props {
		ws: string;
		spaces: ShownSpace[];
		/** Where it goes unless something else is picked: a space, and a page of it or the top. */
		place: SpacePlace;
		under: Page | null;
		onclose: () => void;
		/** Shows the page made, with the text to start it with. */
		onmade: (id: string, named: boolean, body: string) => void;
		/** Opens a template to change it. */
		ontemplate: (id: string) => void;
	}
	let { ws, spaces, place, under, onclose, onmade, ontemplate }: Props = $props();
	const uid = $props.id();

	const replica = $derived(engine.replica(ws));
	const templates = $derived(replica?.templates() ?? []);
	let title = $state('');
	let picked = $state.raw<Picked>(untrack(() => ({ page: under, place })));
	let picking = $state(false);
	let chosen = $state('');
	const template = $derived(templates.find((t) => t.id === chosen));
	const home = $derived(
		picked.place ??
			spaces.find((s) => replica?.homeOf(picked.page?.spaceId ?? '') === s.id) ??
			place
	);
	const underName = $derived(
		picked.page ? pageTitle(picked.page) : replica ? `Top of the ${spaceName(replica, home)}` : ''
	);

	let field = $state<HTMLInputElement>();
	$effect(() => field?.focus());

	let busy = false;
	async function make() {
		if (busy) return;
		busy = true;
		const name = title.trim();
		try {
			const id = await createPage(ws, home, {
				title: name,
				parentId: picked.page?.id ?? null,
				template
			});
			onclose();
			onmade(id, !!name, template?.body ?? '');
		} catch {
			busy = false;
			toasts.error('The page could not be made.');
		}
	}
	const fieldsOf = (t: PageTemplate) => t.fields.map((f) => f.name).join(', ');
	const headingsOf = (t: PageTemplate) =>
		t.body
			.split('\n')
			.filter((line) => /^#{1,6}\s/.test(line))
			.map((line) => line.replace(/^#+\s*/, ''))
			.join(', ');
</script>

<Modal title="New page" wide top {onclose} onsubmit={make}>
	<label class="field">
		<span>Title</span>
		<input type="text" maxlength="200" autocomplete="off" bind:this={field} bind:value={title} />
	</label>
	{#if replica && spaces.length > 1}
		<fieldset>
			<legend>Add to</legend>
			<div class="homes">
				{#each spaces as s (s.id)}
					<label class="start home" class:on={home.id === s.id}>
						<input
							type="radio"
							name="{uid}-home"
							checked={home.id === s.id}
							onchange={() => (picked = { page: null, place: s })}
						/>
						<span>{spaceName(replica, s)}<small>{usedIn(replica, s)}</small></span>
					</label>
				{/each}
			</div>
		</fieldset>
	{/if}
	{#if picking}
		<PageChoice
			{ws}
			label="Under"
			{spaces}
			tops
			autofocus
			onpick={(p) => {
				picked = p;
				picking = false;
				field?.focus();
			}}
		/>
	{:else}
		<div class="under">
			<span id="{uid}-under">Under</span>
			<span class="name">{underName}</span>
			<Button size="sm" aria-describedby="{uid}-under" onclick={() => (picking = true)}
				>Change</Button
			>
		</div>
	{/if}
	{#if templates.length}
		<fieldset>
			<legend>Start from</legend>
			<div class="starts">
				<label class="start" class:on={!chosen}>
					<input type="radio" name="{uid}-from" value="" bind:group={chosen} />
					<FileText size={16} /><span>Blank page</span>
				</label>
				{#each templates as t (t.id)}
					<label class="start" class:on={chosen === t.id}>
						<input type="radio" name="{uid}-from" value={t.id} bind:group={chosen} />
						<span class="icon" style:color="var(--palette-{t.color})"><FileText size={16} /></span
						><span>{t.name}</span>
					</label>
				{/each}
			</div>
		</fieldset>
	{/if}
	<div class="preview" aria-live="polite">
		{#if template}
			{#if template.fields.length}<p><strong>Fields:</strong> {fieldsOf(template)}</p>{/if}
			{#if headingsOf(template)}<p><strong>Headings:</strong> {headingsOf(template)}</p>{/if}
			<p>
				<Button
					size="sm"
					onclick={() => {
						onclose();
						ontemplate(template.id);
					}}>Edit template</Button
				>
			</p>
		{/if}
	</div>
	{#snippet foot()}
		<Button onclick={onclose}>Cancel</Button>
		<Button type="submit" variant="primary">Create page</Button>
	{/snippet}
</Modal>

<style>
	.field {
		display: grid;
		gap: var(--space-1);
	}
	.field > span,
	.under > span:first-child,
	legend {
		font-size: var(--text-sm);
		font-weight: 550;
	}
	.field input {
		width: 100%;
		min-height: max(var(--tap-min), 34px);
		padding: 0 var(--space-3);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--radius-md);
		background: var(--input-bg);
		color: var(--input-text);
	}
	.under {
		display: flex;
		align-items: center;
		gap: var(--space-3);
	}
	.name {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		color: var(--text-secondary);
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	fieldset {
		min-width: 0;
		margin: 0;
		padding: 0;
		border: none;
	}
	legend {
		padding: 0 0 var(--space-1);
	}
	.starts {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
		gap: var(--space-2);
		max-height: 32vh;
		padding: 2px;
		overflow-y: auto;
	}
	.homes {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 200px), 1fr));
		gap: var(--space-2);
		padding: 2px;
	}
	.home span {
		min-width: 0;
		overflow-wrap: anywhere;
		font-weight: 550;
	}
	.home small {
		display: block;
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 400;
	}
	.start {
		position: relative;
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-height: max(var(--tap-min), 36px);
		padding: var(--space-1) var(--space-3);
		border: var(--border-width) solid var(--border-strong);
		border-radius: var(--radius-md);
		font-size: var(--text-sm);
		cursor: pointer;
	}
	.start input {
		position: absolute;
		inset: 0;
		margin: 0;
		opacity: 0;
		cursor: pointer;
	}
	.start.on {
		border-color: var(--accent);
		box-shadow: inset 0 0 0 1px var(--accent);
		background: var(--accent-soft);
	}
	.start:has(:focus-visible) {
		box-shadow: var(--focus-ring);
	}
	.start :global(svg) {
		flex: none;
	}
	.icon {
		display: inline-flex;
	}
	.preview {
		display: grid;
		gap: var(--space-1);
	}
	.preview strong {
		color: var(--text-primary);
		font-weight: 550;
	}
</style>
