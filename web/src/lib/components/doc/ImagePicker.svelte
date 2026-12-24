<script lang="ts">
	// Choosing an image for a note: one of the note's own image files, or a new one put on it, picked or
	// dropped on the dialog (several dropped go in, in order); an image in
	// Files, copied into the note's files as it is now
	// (ImageFiles, loaded when that source is opened); or one from another
	// site's address, which Preston's server fetches once into its files. Loaded
	// with the editor's tools (DocTools).
	import ImagePlus from '@lucide/svelte/icons/image-plus';
	import { onDestroy, type Component } from 'svelte';
	import { versionUrl } from '../../files';
	import { untilIn } from '../../docs/arriving.svelte';
	import { showPicture } from '../../shownPicture.svelte';
	import { local } from '../../sync/db';
	import { engine } from '../../sync/engine.svelte';
	import type { StoredFile } from '../../sync/entities';
	import { waiting } from '../../sync/waiting.svelte';
	import { toasts } from '../../toasts.svelte';
	import {
		altOf,
		fetchImage,
		fileUrl,
		IMAGE_TYPES,
		keepImage,
		MAX_UPLOAD,
		offline,
		uploadFile,
		uploadImages
	} from '../../uploads';
	import Announcer from '../Announcer.svelte';
	import Button from '../Button.svelte';

	interface Props {
		ws: string;
		noteId: string;
		/** Whether the dialog is open; closing it sets this false. */
		open: boolean;
		/** Choosing what something looks like, a note or a field, rather than an image for the text. */
		picture?: boolean;
		/** For what only the server's own files can be put in: a new one must be there first. */
		first?: boolean;
		/**
		 * Puts the images chosen in the document, in order: each one's address and alt text.
		 * Late, when the dialog was closed before they were here: they go in all the same.
		 */
		onpick: (images: { src: string; alt: string }[], late?: boolean) => void;
		/** Nothing more comes: the dialog is closed, and nothing is on its way. */
		onend?: () => void;
	}

	let {
		ws,
		noteId,
		open = $bindable(),
		picture = false,
		first = picture,
		onpick,
		onend
	}: Props = $props();
	const uid = $props.id();
	let dialog = $state<HTMLDialogElement>();
	let busy = $state(false);
	const images = $derived(
		(engine.replica(ws)?.noteAttachments(noteId) ?? []).filter((f) => IMAGE_TYPES.includes(f.mime))
	);
	// With those that wait on this device to be sent: they can go in the text as well.
	let here = $state.raw<{ id: string; filename: string }[]>([]);
	$effect(() => {
		const ids = first ? [] : waiting.idsOn(noteId);
		void namesHere(ids).then((all) => (here = all));
	});
	async function namesHere(ids: string[]) {
		const found = ids.length ? await local.pictures.bulkGet(ids) : [];
		return found.flatMap((p) => (p ? [{ id: p.id, filename: p.name }] : []));
	}
	const all = $derived([
		...images,
		...here.filter((p) => waiting.has(p.id) && !images.some((i) => i.id === p.id))
	]);
	/** Shows a picture in the list, wherever it is. */
	function thumb(id: string) {
		return (img: HTMLImageElement) => showPicture(img, fileUrl(ws, id)).destroy;
	}
	const subnotebookId = $derived(engine.replica(ws)?.note(noteId)?.subnotebookId ?? null);

	/** Where the images come from: the note's own, or Files. */
	let source = $state<'own' | 'files'>('own');
	const offerFiles = $derived(!picture || !!engine.replica(ws)?.allFiles().length);
	let Files = $state.raw<Component<Record<string, unknown>>>();
	function showFiles() {
		source = 'files';
		if (!Files) void import('./ImageFiles.svelte').then((m) => (Files = m.default as never));
	}

	$effect(() => {
		if (open && dialog && !dialog.open) dialog.showModal();
		else if (!open && dialog?.open) dialog.close();
	});

	let closed = false;
	onDestroy(() => {
		closed = true;
		if (!busy) onend?.();
	});
	/** Begins waiting for images, and gives what hands them on, or none, once that is over. */
	function waitFor() {
		busy = true;
		// Those of now: closed, the next dialog may have others, and the page another note.
		const [to, give, end] = [noteId, onpick, onend];
		return (images: { id: string; name: string }[] = []) => {
			busy = false;
			// The look of the note there was is not for the one there is now.
			if (images.length && !(picture && noteId !== to)) {
				if (!closed) open = false;
				give(
					images.map((f) => ({ src: fileUrl(ws, f.id), alt: altOf(f.name) })),
					closed
				);
			}
			if (closed) end?.();
		};
	}

	function pick(id: string, filename: string) {
		open = false;
		onpick([{ src: fileUrl(ws, id), alt: altOf(filename) }]);
	}

	/** Takes the images among `files`, in order, and puts in each one taken. */
	async function put(files: File[]) {
		if (busy || !files.length) return;
		const done = waitFor();
		let images: Awaited<ReturnType<typeof uploadImages>> = [];
		try {
			images = await uploadImages(ws, noteId, files, first);
		} finally {
			done(images);
		}
	}

	/** Why one from Files is not in. Said in the dialog: a message under it would not be seen. */
	let notCopied = $state('');
	/** A file in Files: its version as it is now, copied into the note's files. */
	async function copy(f: StoredFile) {
		const v = f.current;
		if (busy || !v) return;
		problem = notCopied = '';
		if (v.size > MAX_UPLOAD) {
			notCopied = 'Images can be at most 25 MB.';
			return;
		}
		const done = waitFor();
		let image: { id: string; name: string }[] = [];
		try {
			// One opened here before is here without a connection too.
			const res = await fetch(versionUrl(ws, v.id));
			if (!res.ok) {
				if (offline()) throw new TypeError('offline');
				throw new Error('That file could not be read.');
			}
			const file = new File([await res.blob()], f.name, { type: v.mime });
			const id = await (first ? uploadFile : keepImage)(ws, noteId, file);
			image = [{ id, name: f.name }];
		} catch (err) {
			notCopied =
				err instanceof TypeError
					? 'That image is not on this device. Getting it needs a connection.'
					: err instanceof Error
						? err.message
						: 'The image could not be copied.';
			if (closed || !open) toasts.error(notCopied);
		} finally {
			done(image);
		}
	}

	// An image by its address, fetched by Preston's server.
	let address = $state('');
	let problem = $state('');
	async function fromLink(e: SubmitEvent) {
		e.preventDefault();
		const url = address.trim();
		if (busy || !url) return;
		problem = '';
		const done = waitFor();
		let image: { id: string; name: string }[] = [];
		try {
			image = [await fetchImage(ws, noteId, url)];
			address = '';
		} catch (err) {
			problem = err instanceof Error ? err.message : 'The image could not be fetched.';
		} finally {
			done(image);
		}
	}

	function upload(e: Event & { currentTarget: HTMLInputElement }) {
		const file = e.currentTarget.files?.[0];
		e.currentTarget.value = '';
		if (file) void untilIn(noteId, () => put([file]));
	}

	// Files dragged over the dialog (or the backdrop around it, which is the
	// dialog's too): it takes them, and the editor behind never sees the drop.
	let over = $state(0);
	const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false;
	function dragenter(e: DragEvent) {
		if (!hasFiles(e)) return;
		e.preventDefault();
		over++;
	}
	function dragover(e: DragEvent) {
		if (!hasFiles(e)) return;
		e.preventDefault();
		e.stopPropagation();
		if (e.dataTransfer) e.dataTransfer.dropEffect = busy ? 'none' : 'copy';
	}
	function dragleave(e: DragEvent) {
		if (!hasFiles(e)) return;
		over = Math.max(0, over - 1);
	}
	function drop(e: DragEvent) {
		if (!hasFiles(e)) return;
		e.preventDefault();
		e.stopPropagation();
		over = 0;
		const files = Array.from(e.dataTransfer?.files ?? []);
		void untilIn(noteId, () => put(files));
	}
</script>

<dialog
	bind:this={dialog}
	class="picker"
	aria-labelledby="image-picker-title"
	onclose={() => {
		open = false;
		over = 0;
		notCopied = '';
		problem = '';
	}}
	ondragenter={dragenter}
	ondragover={dragover}
	ondragleave={dragleave}
	ondrop={drop}
>
	<h2 id="image-picker-title">{picture ? 'Choose a picture' : 'Insert an image'}</h2>
	{#if offerFiles}<div class="sources" role="group" aria-label="Where the image comes from">
			<button
				type="button"
				aria-pressed={source === 'own'}
				title="The images already on this note"
				onclick={() => ((source = 'own'), (notCopied = ''))}>This note</button
			>
			<button
				type="button"
				aria-pressed={source === 'files'}
				title="Choose an image from Files: a copy of it goes on this note"
				onclick={showFiles}>Files</button
			>
		</div>{/if}
	{#if source === 'files'}
		{#if Files}
			<Files
				{ws}
				{subnotebookId}
				{busy}
				onpick={(f: StoredFile) => void untilIn(noteId, () => copy(f))}
			/>
			{#if notCopied}<p class="problem" role="alert">{notCopied}</p>{/if}
		{/if}
	{:else if all.length}
		<ul class="grid" aria-label="Images on this note">
			{#each all as img (img.id)}
				<li>
					<button type="button" onclick={() => pick(img.id, img.filename)}>
						<img alt="" loading="lazy" draggable="false" {@attach thumb(img.id)} />
						<span>{img.filename}</span>
					</button>
				</li>
			{/each}
		</ul>
	{:else}
		<p class="hint">This note has no images yet. Upload one or drop it here.</p>
	{/if}
	<form class="link" onsubmit={(e) => void untilIn(noteId, () => fromLink(e))}>
		<label for={`${uid}-link`}>From a link</label>
		<div class="row">
			<input
				id={`${uid}-link`}
				type="url"
				placeholder="https://"
				bind:value={address}
				aria-describedby={problem ? `${uid}-problem` : `${uid}-about`}
				aria-invalid={problem ? 'true' : undefined}
				disabled={busy}
			/>
			<button
				type="submit"
				title="Preston keeps a copy of the image on this note"
				disabled={busy || !address.trim()}>{picture ? 'Use it' : 'Put in'}</button
			>
		</div>
		{#if problem}
			<p class="problem" id={`${uid}-problem`} role="alert">{problem}</p>
		{:else}
			<p class="about" id={`${uid}-about`}>
				Preston keeps a copy of it, so the site never sees who reads this note.
			</p>
		{/if}
	</form>
	<div class="actions">
		<label class="upload" class:busy>
			<input
				type="file"
				class="visually-hidden"
				accept={IMAGE_TYPES.join(',')}
				onchange={upload}
				disabled={busy}
			/>
			<ImagePlus size={15} />{busy ? 'Working…' : 'Upload an image'}
		</label>
		<Button onclick={() => (open = false)}>Cancel</Button>
	</div>
	{#if over > 0 && !busy}
		<div class="drop" aria-hidden="true"><strong>Drop to put it in the note</strong></div>
	{/if}
	{#if open}<Announcer inDialog />{/if}
</dialog>

<style>
	.picker {
		width: min(520px, calc(100vw - 32px));
		max-height: 80vh;
		padding: calc(var(--space-5) - 1px);
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-lg);
		background: var(--dialog-bg);
		color: var(--text-primary);
		box-shadow: var(--shadow-lg);
	}
	.picker::backdrop {
		/* With the value as written, for browsers whose ::backdrop does not inherit custom properties. */
		background: var(--scrim, oklch(0 0 0 / 0.25));
	}
	h2 {
		font-size: var(--text-xl);
	}
	.hint {
		margin-top: var(--space-3);
		font-size: var(--text-sm);
		color: var(--text-secondary);
	}
	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(110px, 1fr));
		gap: var(--space-2);
		margin: var(--space-4) 0 0;
		padding: 0;
		list-style: none;
	}
	.grid button {
		display: grid;
		gap: var(--space-1);
		width: 100%;
		padding: calc(var(--space-1) - 1px);
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-md);
		background: var(--surface-1);
		color: var(--text-primary);
		font-size: var(--text-xs);
		text-align: left;
		cursor: pointer;
	}
	.grid button:hover {
		border-color: var(--border-strong);
	}
	.grid img {
		width: 100%;
		aspect-ratio: 4 / 3;
		object-fit: cover;
		border-radius: var(--radius-sm);
		background: var(--surface-2);
	}
	.grid span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.sources {
		display: flex;
		gap: var(--space-1);
		margin-top: var(--space-3);
	}
	.sources button {
		min-height: max(var(--tap-min), 28px);
		padding: 0 calc(var(--space-2) - 1px);
		border: var(--border-width) solid var(--border-control);
		border-radius: var(--radius-md);
		background: none;
		color: var(--text-secondary);
		font-size: var(--text-sm);
		cursor: pointer;
	}
	.sources button[aria-pressed='true'] {
		border-color: var(--accent);
		background: var(--accent-soft);
		color: var(--text-primary);
	}
	.link {
		display: grid;
		gap: var(--space-1);
		margin-top: var(--space-4);
		font-size: var(--text-sm);
	}
	.link label {
		font-weight: 600;
	}
	.link .row {
		display: flex;
		gap: var(--space-2);
	}
	.link input {
		flex: 1;
		min-width: 0;
		min-height: max(var(--tap-min), 32px);
		padding: calc(var(--space-1) - 1px) calc(var(--space-2) - 1px);
		border: var(--border-width) solid var(--border-control);
		border-radius: var(--radius-sm);
		background: var(--surface-0);
		color: var(--text-primary);
	}
	.link .row button {
		min-height: max(var(--tap-min), 32px);
		padding: 0 calc(var(--space-3) - 1px);
		border: var(--border-width) solid var(--border-control);
		border-radius: var(--radius-md);
		background: none;
		color: var(--text-primary);
		cursor: pointer;
	}
	.link .row button:disabled {
		cursor: default;
		opacity: 0.5;
	}
	.about {
		color: var(--text-secondary);
		font-size: var(--text-xs);
	}
	.problem {
		color: var(--danger);
		font-size: var(--text-xs);
	}
	.actions {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		margin-top: var(--space-4);
	}
	.upload {
		position: relative;
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		min-height: max(var(--tap-min), 32px);
		padding: 0 calc(var(--space-3) - 1px);
		border: var(--border-width) solid var(--border-control);
		border-radius: var(--radius-md);
		cursor: pointer;
	}
	.upload:has(:focus-visible) {
		box-shadow: var(--focus-ring);
	}
	.upload.busy {
		color: var(--text-secondary);
	}
	.drop {
		position: absolute;
		inset: var(--space-2);
		display: flex;
		align-items: center;
		justify-content: center;
		border: var(--border-width) dashed var(--accent);
		border-radius: var(--radius-md);
		background: var(--accent-soft);
		color: var(--text-primary);
		pointer-events: none;
	}
</style>
