<script lang="ts">
	// Another note beside the one that is open, to read or to write in. It may be the same one,
	// to have two places of it in sight (sync/openDoc.ts).
	import X from '@lucide/svelte/icons/x';
	import { isLocked } from '../../noteLock';
	import { noteDevice } from '../../noteDevice.svelte';
	import { noteHref, noteTitle, whereIs } from '../../notes';
	import { preferences } from '../../preferences.svelte';
	import { mayEdit } from '../../subnotebookRole';
	import { engine } from '../../sync/engine.svelte';
	import Button from '../Button.svelte';
	import DocEditor from '../doc/DocEditor.svelte';
	import NotePicker from './NotePicker.svelte';

	interface Props {
		ws: string;
		/** The note it shows, or null before one is chosen. */
		noteId: string | null;
		onclose: () => void;
	}
	let { ws, noteId, onclose }: Props = $props();

	const replica = $derived(engine.replica(ws));
	const note = $derived(noteId && replica?.isLive(noteId) ? replica.note(noteId) : undefined);
	const fixed = $derived(
		!!note && (isLocked(note) || !mayEdit(ws, note.subnotebookId) || noteDevice.reads(note.id))
	);
	const show = (id: string) => noteDevice.setBeside(ws, id);

	let picking = $state(false);
	let editor = $state<DocEditor>();
	let width = $state(0);
	const tools = $derived(preferences.current.noteToolbar && !fixed ? editor?.toolbar() : null);
	let chooser = $state<HTMLElement>();
	/** Puts the focus where another note is chosen. */
	export const focus = () => chooser?.querySelector('button')?.focus();
</script>

<header>
	<span bind:this={chooser}>
		<Button size="sm" onclick={() => (picking = true)}
			>{note ? 'Another note…' : 'Choose a note…'}</Button
		>
	</span>
	{#if note}
		<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- noteHref resolves it -->
		<a href={noteHref(note)} title="Open it by itself">Open</a>
	{/if}
	<button type="button" aria-label="Close the note beside" title="Close" onclick={onclose}
		><X size={16} /></button
	>
</header>
{#if tools}
	<div class="tools" bind:clientWidth={width}>
		<tools.Toolbar {...tools} room={width} />
	</div>
{/if}
<div class="body">
	{#if note}
		<h2>{noteTitle(note)}</h2>
		{#if replica}
			<p>
				{whereIs(replica, note)}{#if fixed}, only to read{/if}
			</p>
		{/if}
		{#key note.id}
			<DocEditor
				bind:this={editor}
				{ws}
				noteId={note.id}
				markdown={note.body}
				label="Note beside"
				placeholder="Start writing."
				note
				locked={fixed}
				commentable={false}
				onnote={show}
			/>
		{/key}
	{:else}
		<p>
			{noteId ? 'That note is in the trash, or not available here.' : 'Choose a note to show here.'}
		</p>
	{/if}
</div>

{#if picking}
	<NotePicker
		{ws}
		title="Show a note beside this one"
		label="Note"
		onpick={(picked) => picked?.note && show(picked.note.id)}
		onclose={() => (picking = false)}
	/>
{/if}

<style>
	header {
		display: flex;
		flex: none;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-2) var(--space-3);
	}
	a {
		align-content: center;
		color: var(--accent-text);
		font-size: var(--text-sm);
	}
	header > button {
		display: grid;
		place-items: center;
		width: max(var(--tap-min), 28px);
		height: max(var(--tap-min), 28px);
		margin-left: auto;
		padding: 0;
		border: none;
		border-radius: var(--radius-md);
		background: none;
		color: var(--text-secondary);
		cursor: pointer;
	}
	header > button:hover {
		background: var(--button-ghost-hover);
	}
	.tools {
		flex: none;
		min-width: 0;
		padding: 0 var(--space-3) var(--space-1);
	}
	.body {
		flex: 1;
		min-height: 0;
		padding: var(--space-4) var(--space-5) var(--space-7);
		overflow-y: auto;
		border-top: var(--border-width) solid var(--border);
		background: var(--surface-0);
	}
	h2 {
		margin: 0;
		font-size: var(--text-xl);
		overflow-wrap: anywhere;
	}
	p {
		margin: 0 0 var(--space-3);
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
</style>
