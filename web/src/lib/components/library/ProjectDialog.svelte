<script lang="ts">
	// A new project: its title, what it is, the series it is in, and its
	// author. For one there is, the rest of its details too.
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { TYPE_ICONS } from '../../book/icons';
	import { STATUS_NAMES, TYPE_NAMES } from '../../book/names';
	import { coverColor, nextColor } from '../../book/shelf';
	import { setStatus } from '../../menus';
	import { session } from '../../session.svelte';
	import {
		createProject,
		createSeries,
		nextSeriesNumber,
		updateProject,
		type ProjectFields
	} from '../../sync/data';
	import { PROJECT_STATUSES, PROJECT_TYPES, type ProjectType } from '../../sync/entities';
	import { engine } from '../../sync/engine.svelte';
	import { PALETTE } from '../../theme/palette';
	import { toasts } from '../../toasts.svelte';
	import { ui } from '../../ui.svelte';
	import Button from '../Button.svelte';
	import Modal from '../files/Modal.svelte';
	import TextInput from '../TextInput.svelte';

	const NEW = 'new';
	/** A language tag: "en-US". */
	const LANGUAGE = '[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*';
	const uid = $props.id();
	const ws = session.library?.id ?? '';
	const replica = engine.replica(ws);
	const allSeries = replica?.allSeries() ?? [];
	const others = [...(replica?.projects() ?? []), ...(replica?.archivedProjects() ?? [])];

	// Read once, as it opens: what is typed stays whatever syncs meanwhile.
	const id = 'id' in ui.project ? ui.project.id : null;
	const had = id ? replica?.project(id) : undefined;
	const startSeries =
		'seriesId' in ui.project ? (ui.project.seriesId ?? '') : (had?.seriesId ?? '');
	const numberIn = (seriesId: string) =>
		nextSeriesNumber(others.filter((p) => p.seriesId === seriesId).map((p) => p.seriesNumber));

	let name = $state(had?.name ?? '');
	let type = $state<ProjectType>(had?.type ?? 'novel');
	const inSeries = allSeries.some((s) => s.id === startSeries) ? startSeries : '';
	let seriesId = $state(inSeries);
	let seriesName = $state('');
	let number = $state(had?.seriesNumber ?? (inSeries ? numberIn(inSeries) : ''));
	// Most people write under one name: the last project's.
	let author = $state(had?.authorName ?? others.findLast((p) => p.authorName)?.authorName ?? '');
	let subtitle = $state(had?.subtitle ?? '');
	let status = $state(had?.status ?? 'drafting');
	let language = $state(had?.language ?? 'en-US');
	let description = $state(had?.description ?? '');
	let color = $state(had ? coverColor(had.color) : nextColor(others.map((p) => p.color)));
	let busy = $state(false);

	/** Picking a series offers the next number in it; the one it is in already keeps its own. */
	function pickSeries() {
		if (had && seriesId === had.seriesId) number = had.seriesNumber;
		else if (seriesId === NEW) number = '1';
		else number = seriesId ? numberIn(seriesId) : '';
	}

	const ready = $derived(!!name.trim() && (seriesId !== NEW || !!seriesName.trim()) && !busy);

	/** The series chosen, made first when it is a new one. */
	const chosenSeries = async () =>
		seriesId === NEW ? createSeries(ws, seriesName) : seriesId || null;

	async function save() {
		if (!ready) return;
		busy = true;
		try {
			const made = await engine.group(async () => {
				const fields = {
					name: name.trim(),
					type,
					color,
					authorName: author.trim(),
					seriesId: await chosenSeries(),
					seriesNumber: seriesId ? number.trim() : ''
				};
				if (!had) return createProject(ws, fields);
				await saveChanges({
					...fields,
					subtitle: subtitle.trim(),
					language: language.trim() || 'en-US',
					description: description.trim()
				});
				return null;
			});
			ui.close();
			if (made) await goto(resolve('/(app)/projects/[id]', { id: made }));
		} catch (err) {
			busy = false;
			toasts.error(err instanceof Error ? err.message : 'The project could not be saved.');
		}
	}

	/** Sends only what changed, so an edit made elsewhere to another field stays. */
	async function saveChanges(fields: ProjectFields) {
		if (!had) return;
		const changed = Object.fromEntries(
			Object.entries(fields).filter(([k, v]) => v !== had[k as keyof typeof had])
		);
		if (Object.keys(changed).length) await updateProject(ws, had.id, changed);
		await setStatus(ws, had, status);
	}
</script>

<Modal
	title={had ? 'Writing project details' : 'New writing project'}
	wide
	onclose={() => ui.close()}
	onsubmit={() => void save()}
>
	<TextInput label="Title" bind:value={name} required maxlength={200} autocomplete="off" />
	{#if had}<TextInput label="Subtitle" bind:value={subtitle} maxlength={300} />{/if}

	<fieldset>
		<legend>Type</legend>
		<div class="types">
			{#each PROJECT_TYPES as t (t)}
				{@const Icon = TYPE_ICONS[t]}
				<label class="type">
					<input
						class="visually-hidden"
						type="radio"
						name="{uid}-type"
						value={t}
						bind:group={type}
					/>
					<span><Icon size={18} />{TYPE_NAMES[t]}</span>
				</label>
			{/each}
		</div>
	</fieldset>

	<div class="pair">
		<label class="select">
			<span>Series</span>
			<select bind:value={seriesId} onchange={pickSeries}>
				<option value="">None</option>
				{#each allSeries as s (s.id)}<option value={s.id}>{s.name}</option>{/each}
				<option value={NEW}>New series…</option>
			</select>
		</label>
		{#if seriesId}
			<TextInput label="Number in the series" bind:value={number} maxlength={20} />
		{/if}
	</div>
	{#if seriesId === NEW}
		<TextInput label="Series name" bind:value={seriesName} required maxlength={200} />
	{/if}
	<TextInput label="Author" bind:value={author} maxlength={200} />

	{#if had}
		<div class="pair">
			<label class="select">
				<span>Status</span>
				<select bind:value={status}>
					{#each PROJECT_STATUSES as s (s)}<option value={s}>{STATUS_NAMES[s]}</option>{/each}
				</select>
			</label>
			<TextInput
				label="Language, as a code"
				bind:value={language}
				maxlength={35}
				placeholder="en-US"
				pattern={LANGUAGE}
				title="A language code, such as en-US or fr"
			/>
		</div>
		<label class="select">
			<span>Description</span>
			<textarea rows="4" maxlength="10000" bind:value={description}></textarea>
		</label>
	{/if}

	<fieldset>
		<legend>Cover color</legend>
		<div class="swatches">
			{#each PALETTE as c (c)}
				<label class="swatch" title={c}>
					<input
						class="visually-hidden"
						type="radio"
						name="{uid}-color"
						value={c}
						bind:group={color}
						aria-label={c}
					/>
					<span style:background={`var(--cover-${c})`}></span>
				</label>
			{/each}
		</div>
	</fieldset>

	{#snippet foot()}
		<Button onclick={() => ui.close()}>Cancel</Button>
		<Button type="submit" variant="primary" disabled={!ready}
			>{had ? 'Save' : 'Create project'}</Button
		>
	{/snippet}
</Modal>

<style>
	fieldset {
		min-width: 0;
		margin: 0;
		padding: 0;
		border: none;
	}
	legend,
	.select > span {
		padding: 0;
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 600;
	}
	.types {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(118px, 1fr));
		gap: var(--space-2);
		margin-top: var(--space-1);
	}
	.type span {
		display: grid;
		justify-items: center;
		gap: var(--space-1);
		padding: var(--space-2) var(--space-1);
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-md);
		color: var(--text-secondary);
		font-size: var(--text-sm);
		cursor: pointer;
	}
	.type span:hover {
		border-color: var(--border-strong);
		color: var(--text-primary);
	}
	.type input:checked + span {
		border-color: var(--accent);
		background: var(--accent-soft);
		color: var(--text-primary);
		font-weight: 600;
	}
	.type input:focus-visible + span,
	.swatch input:focus-visible + span {
		box-shadow: var(--focus-ring);
	}
	.type,
	.swatch {
		position: relative;
	}
	.pair {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
		gap: var(--space-3);
	}
	.select {
		display: grid;
		align-content: start;
		gap: var(--space-1);
	}
	select,
	textarea {
		width: 100%;
		min-height: max(var(--tap-min), calc(34px * var(--control-scale)));
		padding: 0 calc(var(--space-2) - 1px);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--input-radius);
		background: var(--input-bg);
		color: var(--input-text);
	}
	textarea {
		padding: var(--space-2) calc(var(--space-3) - 1px);
		resize: vertical;
	}
	.swatches {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
		margin-top: var(--space-1);
	}
	.swatch {
		display: grid;
		place-items: center;
	}
	.swatch span {
		width: 26px;
		height: 26px;
		border: 2px solid var(--dialog-bg);
		border-radius: 50%;
		cursor: pointer;
	}
	.swatch input:checked + span {
		outline: 2px solid var(--accent);
	}
</style>
