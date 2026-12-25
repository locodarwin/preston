<script lang="ts">
	// The drawing editor, full screen over the page. The editor itself is lib/drawing/Editor.svelte
	// and knows nothing of notes: this gives it a drawing's rows, the note's pictures and the app's
	// colors, and holds the drawing's name. Every action is written as it ends, so others see it
	// at once and two people editing different shapes keep both. Opened from DrawingView; with
	// readonly, it only shows the drawing large.
	import { onMount, untrack } from 'svelte';
	import { announce } from '../../announce.svelte';
	import type { DrawingHost } from '../../drawing';
	import Editor from '../../drawing/Editor.svelte';
	import { attachmentOf, livePaint, withFilePaint } from '../../drawingPaint';
	import { drawingOf } from '../../drawingRows';
	import { part } from '../../part';
	import { saveBlob } from '../../pictureAddress';
	import { loseWords } from '../../recovered/lose';
	import {
		opened,
		renameDrawing,
		setDrawingOption,
		shapesOf,
		writeShapes
	} from '../../sync/drawings.svelte';
	import { engine } from '../../sync/engine.svelte';
	import { openText } from '../../sync/openTexts';
	import { keyBetween } from '../../sync/sortkey';
	import { tokenVar } from '../../theme/css';
	import { toasts } from '../../toasts.svelte';
	import { fileUrl, uploadImages } from '../../uploads';
	import { uuid } from '../../uuid';
	import Announcer from '../Announcer.svelte';
	import { Draft } from '../notes/draft.svelte';

	interface Props {
		ws: string;
		noteId: string;
		id: string;
		readonly?: boolean;
		onclose: (changed: boolean) => void;
	}
	let { ws, noteId, id, readonly = false, onclose }: Props = $props();

	let dialog = $state<HTMLDialogElement>();
	let editor = $state<Editor>();
	// Just opened from a file: what was taken out of it is said once.
	const notice = untrack(() => opened.get(id) ?? null);
	onMount(() => void opened.delete(id));
	const replica = $derived(engine.replica(ws));
	const drawing = $derived.by(() => {
		const row = replica?.get('note_drawing', id);
		return row ? drawingOf(row.values) : null;
	});
	const shapes = $derived(replica ? shapesOf(ws, noteId, id) : []);

	// A picture from the note's files, or a new one.
	let choosing = $state(false);
	let chosen: ((id: string | null) => void) | undefined;
	let Picker = $state.raw<typeof import('../doc/ImagePicker.svelte').default>();
	function answer(picture: string | null) {
		chosen?.(picture);
		chosen = undefined;
	}
	$effect(() => {
		if (choosing && !Picker)
			void part(
				() => import('../doc/ImagePicker.svelte'),
				() => {
					choosing = false;
					answer(null);
				}
			).then((m) => (Picker = m.default));
	});

	const host: DrawingHost = {
		get name() {
			return drawing?.name ?? '';
		},
		get grid() {
			return !!drawing?.grid;
		},
		get snap() {
			return !!drawing?.snap;
		},
		get shapes() {
			return shapes;
		},
		write: (edits) => writeShapes(ws, noteId, id, edits),
		setOption: (option, on) => void setDrawingOption(ws, id, option, on),
		newId: uuid,
		keyBetween,
		paint: (font) => livePaint(ws, font),
		filePaint: (list, use) => withFilePaint(ws, list, use, 30 * 1024 * 1024),
		fonts: [
			{ id: 'sans', name: 'Sans' },
			{ id: 'serif', name: 'Serif' },
			{ id: 'mono', name: 'Code' }
		],
		color: tokenVar,
		choosePicture() {
			answer(null);
			choosing = true;
			return new Promise((done) => (chosen = done));
		},
		pictureUrl: (picture) => fileUrl(ws, picture),
		async addPictures(files) {
			const put = await uploadImages(ws, noteId, files, true);
			return put.length === files.length ? put.map((p) => p.id) : null;
		},
		lost: (text) => loseWords({ ws, note: noteId, key: uuid(), text, why: 'shape-removed' }),
		saveFile: (name, blob) => saveBlob(blob, name),
		announce,
		fail: (words) => void toasts.error(words),
		typing: (save) => openText({ save, leaving: true })
	};

	onMount(() => dialog?.showModal());

	const name = $derived(drawing?.name ?? '');
	const nameDraft = new Draft(
		(name, from, own) =>
			void renameDrawing(ws, id, name, { typing: true, from: { name: from }, own: { name: own } }),
		{ short: true }
	);
	$effect(() => {
		const stored = name;
		untrack(() => nameDraft.follow(stored));
	});
	$effect(() => () => nameDraft.flush());
</script>

<dialog
	bind:this={dialog}
	class="editor"
	aria-label={readonly ? name || 'Drawing' : `Edit ${name || 'drawing'}`}
	onclose={(e) => e.target === dialog && onclose(editor?.changed() ?? false)}
>
	<Editor bind:this={editor} {host} {readonly} {title} {notice} onclose={() => dialog?.close()} />
	{#if choosing && Picker}
		<Picker
			{ws}
			{noteId}
			first
			bind:open={choosing}
			onpick={(images) => {
				choosing = false;
				answer(images[0] ? attachmentOf(images[0].src) : null);
			}}
			onend={() => answer(null)}
		/>
	{/if}
	<Announcer inDialog />
</dialog>

{#snippet title()}
	{#if readonly}
		<h2>{name || 'Drawing'}</h2>
	{:else}
		<label class="name">
			<span class="visually-hidden">Drawing name</span>
			<input
				type="text"
				value={nameDraft.text}
				oninput={(e) => nameDraft.typed(e.currentTarget.value)}
				maxlength="200"
				placeholder="Untitled drawing"
				onblur={() => nameDraft.left()}
				onkeydown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
				{@attach nameDraft.field}
			/>
		</label>
	{/if}
{/snippet}

<style>
	.editor {
		width: 100vw;
		max-width: none;
		height: 100vh;
		height: 100dvh;
		max-height: none;
		margin: 0;
		padding: 0;
		border: 0;
		background: var(--dialog-bg);
		color: var(--text-primary);
	}
	.editor[open] {
		display: flex;
		flex-direction: column;
	}
	h2 {
		flex: 1;
		font-size: var(--text-lg);
	}
	.name {
		flex: 1 1 160px;
		min-width: 120px;
		max-width: 280px;
	}
	.name input {
		width: 100%;
		min-height: max(var(--tap-min), 32px);
		padding: 0 calc(var(--space-2) - 1px);
		border: var(--border-width) solid transparent;
		border-radius: var(--input-radius);
		background: transparent;
		color: var(--text-primary);
		font-weight: 600;
		font-size: var(--text-md);
	}
	.name input:hover,
	.name input:focus {
		border-color: var(--border-control);
		background: var(--input-bg);
	}
</style>
