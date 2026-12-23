<script lang="ts">
	// Turns the Markdown folder of a project on or off on this computer, in the
	// desktop app (docs/markdown-folder.md).
	import { onMount, untrack } from 'svelte';
	import FolderOpen from '@lucide/svelte/icons/folder-open';
	import { announce } from '../../announce.svelte';
	import { showFolder } from '../../desktop';
	import { folders, lookAt, turnFolder, whatIsLeft } from '../../markdownFolder/folders.svelte';
	import Button from '../Button.svelte';
	import ExchangeDialog from './ExchangeDialog.svelte';

	interface Props {
		project: { id: string; name: string };
		onclose: () => void;
	}
	let { project, onclose }: Props = $props();
	const id = untrack(() => project.id);
	const folder = $derived(folders.get(id));
	let busy = $state(false);
	let error = $state('');

	const STOPPED = {
		unreachable: 'Your Documents folder can’t be reached. Preston will try again.',
		linked:
			'Documents/Preston, or this project’s folder in it, is a link to another place, and Preston writes to no links. Put an ordinary folder there, or remove the link.',
		unsaved:
			'The files are up to date, but Preston can’t save its list of them on this computer. It will try again.',
		unread:
			'Preston can’t read its list of the files, so nothing is written. It will try again. If this stays, turn the folder on here.',
		failed: 'Nothing can be written in the folder. Preston will try again.',
		'disk-full': 'This computer’s disk is nearly full, so the files are not up to date.',
		'too-much': 'There is too much to write, so the files are not up to date.'
	};
	const stopped = $derived(
		(folder?.on || folder?.stopped === 'unread') && folder.stopped && folder.stopped in STOPPED
			? STOPPED[folder.stopped as keyof typeof STOPPED]
			: ''
	);
	const left = $derived(folder?.on ? whatIsLeft(folder.left) : '');

	const say = (err: unknown) =>
		(error = typeof err === 'string' && err ? err : 'That did not work. Try again.');
	onMount(() => void lookAt(id).catch(say));

	async function turn(on: boolean) {
		busy = true;
		error = '';
		try {
			const now = await turnFolder(id, on);
			announce(now.on ? 'The Markdown folder is on.' : 'The Markdown folder is off.');
		} catch (err) {
			say(err);
		} finally {
			busy = false;
		}
	}
	const show = () => void showFolder(id).catch(say);
</script>

<ExchangeDialog title="Markdown folder" {onclose} onsubmit={onclose}>
	{#if folder}
		<label class="on">
			<input
				type="checkbox"
				checked={folder.on}
				disabled={busy || (folder.allowed === false && !folder.on)}
				onchange={async (e) => {
					const box = e.currentTarget;
					await turn(box.checked);
					box.checked = folder.on;
				}}
			/>
			<span>Keep a copy of {project.name} on this computer</span>
		</label>
		{#if folder.allowed === false}
			<p>
				You chose not to keep copies from this server. To change that, open All places in the app’s
				menu, then the server’s own menu.
			</p>
		{:else}
			<p>
				Preston writes the text and pictures as Markdown files while you work. If you change a file,
				Preston keeps your version beside its own, but does not read it.
			</p>
			{#if folder.path}<p class="path">{folder.path}</p>{/if}
			{#if !folder.local}
				<p>If your access to this project ends, the copy stays on this computer.</p>
			{/if}
			{#if folder.on && folder.stopped === 'deleted'}
				<p role="status">The folder was deleted, so nothing is written.</p>
			{:else if stopped}
				<p role="status">{stopped}</p>
			{/if}
			{#if left && folder.stopped !== 'deleted'}<p role="status">{left}</p>{/if}
			{#if folder.on && folder.newer}
				<p role="status">
					Some files are newer than what this computer has, perhaps from another one. Preston leaves
					them until it has caught up.
				</p>
			{/if}
		{/if}
	{:else if !error}
		<p>Looking…</p>
	{/if}
	{#if error}<p class="error" role="alert">{error}</p>{/if}

	{#snippet foot()}
		<Button type="submit" variant="primary">Done</Button>
		{#if folder?.on && folder.stopped === 'deleted'}
			<Button disabled={busy} onclick={() => void turn(true)}>Write it again</Button>
		{:else if folder?.written || (folder?.path && !folder.on)}
			<Button onclick={show}><FolderOpen size={16} />Show folder</Button>
		{/if}
	{/snippet}
</ExchangeDialog>

<style>
	.on {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-height: var(--touch-target);
	}
	.on span {
		overflow-wrap: anywhere;
	}
	.path {
		overflow-wrap: anywhere;
		font-family: var(--font-mono);
		user-select: text;
	}
	.error {
		color: var(--danger);
	}
</style>
