<script lang="ts">
	// Attaching files to a page, by link: chosen from a list, which words in the
	// title narrow. It starts with the pages of the project the files are in.
	// The page then shows each file's newest version.
	import FileText from '@lucide/svelte/icons/file-text';
	import { matches } from '../../files';
	import { engine } from '../../sync/engine.svelte';
	import type { StoredFile } from '../../sync/entities';
	import { linkFile } from '../../sync/files';
	import { toasts } from '../../toasts.svelte';
	import { pageTitle, whereIs } from '../../pages';
	import { placeOfPage } from '../../sync/spaces';
	import Button from '../Button.svelte';
	import Modal from './Modal.svelte';

	let { ws, files, onclose }: { ws: string; files: StoredFile[]; onclose: () => void } = $props();
	const uid = $props.id();
	const replica = $derived(engine.replica(ws));
	let words = $state('');
	let input = $state<HTMLInputElement>();
	$effect(() => input?.focus());

	interface Target {
		id: string;
		title: string;
		where: string;
	}

	/** How many pages are listed: past these, words find the one meant. */
	const LISTED = 30;
	const fitting = $derived.by(() => {
		const r = replica;
		if (!r) return [];
		const own = new Set(files.map((f) => f.projectId).filter(Boolean));
		return r
			.allPages()
			.filter((p) => matches(pageTitle(p), words))
			.map((p) => {
				const owner = placeOfPage(r, p)?.owner;
				return { p, near: owner?.kind === 'project' && own.has(owner.id) };
			})
			.sort(
				(a, b) =>
					Number(b.near) - Number(a.near) ||
					pageTitle(a.p).localeCompare(pageTitle(b.p), undefined, { numeric: true })
			)
			.map(({ p }) => p);
	});
	const found = $derived.by((): Target[] => {
		const r = replica;
		if (!r) return [];
		return fitting
			.slice(0, LISTED)
			.map((p) => ({ id: p.id, title: pageTitle(p), where: whereIs(r, p) }));
	});
	let chosen = $state('');
	const target = $derived(found.find((t) => t.id === chosen));
	const what = $derived(files.length === 1 ? files[0].name : `${files.length} files`);

	async function attach() {
		if (!target) return;
		// Said now: closing takes the files away from this dialog.
		const said = `Attached ${what} to ${target.title}`;
		const pageId = target.id;
		const { done, undo } = engine.track(() =>
			engine.group(async () => {
				for (const f of files) await linkFile(ws, pageId, f.id);
			})
		);
		await done;
		onclose();
		toasts.show(said, { onundo: () => void undo() });
	}
</script>

<Modal title={`Attach ${what}`} wide top {onclose} onsubmit={attach}>
	<p>The page shows the newest version, and follows the file when it changes.</p>
	<label class="field">
		<span>Find a page</span>
		<input bind:this={input} type="search" bind:value={words} placeholder="Words in its title" />
	</label>
	{#if found.length}
		<fieldset class="list">
			<legend class="visually-hidden">{words.trim() ? 'Pages found' : 'Pages'}</legend>
			{#each found as t (t.id)}
				<label class="item" class:on={t.id === chosen}>
					<input type="radio" name="{uid}-target" value={t.id} bind:group={chosen} />
					<FileText size={15} aria-hidden="true" />
					<span class="title">{t.title}</span>
					<span class="where">{t.where}</span>
				</label>
			{/each}
		</fieldset>
		{#if fitting.length > LISTED}
			<p>The first {LISTED} are listed. Type words from a title to find another.</p>
		{/if}
	{:else}
		<p>
			{words.trim()
				? 'No page has those words in its title.'
				: 'There are no pages to attach to yet.'}
		</p>
	{/if}
	{#snippet foot()}
		<Button onclick={onclose}>Cancel</Button>
		<Button type="submit" variant="primary" disabled={!target}>Attach</Button>
	{/snippet}
</Modal>

<style>
	.field {
		display: grid;
		gap: var(--space-1);
	}
	.field span {
		color: var(--text-secondary);
		font-size: var(--text-sm);
		font-weight: 600;
	}
	.field input {
		min-height: max(var(--tap-min), 32px);
		padding: calc(var(--space-1) - 1px) calc(var(--space-2) - 1px);
		border: var(--border-width) solid var(--border-control);
		border-radius: var(--radius-sm);
		background: var(--surface-0);
		color: var(--text-primary);
	}
	.list {
		display: grid;
		max-height: 40vh;
		margin: 0;
		padding: 0;
		overflow-y: auto;
		border: none;
	}
	.item {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-height: max(var(--tap-min), 36px);
		padding: 0 var(--space-2);
		border-radius: var(--radius-md);
		font-size: var(--text-sm);
		cursor: pointer;
	}
	.item:hover {
		background: var(--surface-2);
	}
	.item.on {
		background: var(--accent-soft);
	}
	.title {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.where {
		flex: none;
		color: var(--text-secondary);
		font-size: var(--text-xs);
	}
</style>
