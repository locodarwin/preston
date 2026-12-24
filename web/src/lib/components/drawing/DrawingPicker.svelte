<script lang="ts">
	// Choosing how a new drawing starts: blank, with a few shapes to change,
	// or as an SVG file. Loaded with the editor's tools (DocTools).
	import { DRAWING_STARTERS } from '../../drawing';
	import { part } from '../../part';
	import type { NewDrawing } from '../../sync/drawings.svelte';
	import { keyBetween } from '../../sync/sortkey';
	import { toasts } from '../../toasts.svelte';
	import { uploadImages } from '../../uploads';
	import { uuid } from '../../uuid';
	import Announcer from '../Announcer.svelte';

	interface Props {
		/** The note it goes in, which keeps the pictures of a file. */
		ws: string;
		noteId: string;
		/** Whether the dialog is open; closing it sets this false. */
		open: boolean;
		/** Makes the drawing chosen. */
		onpick: (start: NewDrawing) => void;
	}

	let { ws, noteId, open = $bindable(), onpick }: Props = $props();
	let dialog = $state<HTMLDialogElement>();

	$effect(() => {
		if (open && dialog && !dialog.open) dialog.showModal();
		else if (!open && dialog?.open) dialog.close();
	});

	function pick(start: NewDrawing) {
		open = false;
		onpick(start);
	}

	let input = $state<HTMLInputElement>();
	let isReading = $state(false);
	async function read(file: File | undefined) {
		if (!file || isReading) return;
		isReading = true;
		try {
			const { drawingOfFile } = await part(
				() => import('../../drawing/open'),
				() => (isReading = false)
			);
			const start = await drawingOfFile(file, {
				newId: uuid,
				keyBetween,
				async addPictures(files) {
					const put = await uploadImages(ws, noteId, files, true);
					return put.length === files.length ? put.map((p) => p.id) : null;
				},
				fail: (words) => void toasts.error(words)
			});
			// Closed while it was read: nothing is made.
			if (start && open) pick(start);
		} finally {
			isReading = false;
		}
	}
</script>

<dialog
	bind:this={dialog}
	class="picker"
	aria-labelledby="drawing-picker-title"
	onclose={() => (open = false)}
>
	<h2 id="drawing-picker-title">Insert a drawing</h2>
	<p class="hint">It opens full screen to draw in. Everyone who can edit the note can change it.</p>
	<ul aria-label="How it starts">
		{#each DRAWING_STARTERS as s (s.id)}
			<li>
				<button type="button" onclick={() => pick(s)}>
					<span class="name">{s.label}</span>
					<span class="detail">{s.detail}</span>
				</button>
			</li>
		{/each}
		<li>
			<button type="button" disabled={isReading} onclick={() => input?.click()}>
				<span class="name">{isReading ? 'Opening the file…' : 'Open an SVG file'}</span>
				<span class="detail">A drawing or icon from elsewhere, to change</span>
			</button>
			<input
				bind:this={input}
				type="file"
				accept=".svg,image/svg+xml"
				aria-label="SVG file"
				hidden
				onchange={(e) => {
					const [file] = e.currentTarget.files ?? [];
					e.currentTarget.value = '';
					void read(file);
				}}
			/>
		</li>
	</ul>
	<div class="actions">
		<form method="dialog"><button>Cancel</button></form>
	</div>
	{#if open}<Announcer inDialog />{/if}
</dialog>

<style>
	.picker {
		width: min(480px, calc(100vw - 32px));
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
		margin-top: var(--space-2);
		font-size: var(--text-sm);
		color: var(--text-secondary);
	}
	ul {
		display: grid;
		gap: var(--space-1);
		margin: var(--space-4) 0 0;
		padding: 0;
		list-style: none;
	}
	li button {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: var(--space-3);
		width: 100%;
		min-height: max(var(--tap-min), 36px);
		padding: calc(var(--space-1) - 1px) calc(var(--space-3) - 1px);
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-md);
		background: var(--surface-1);
		color: var(--text-primary);
		font-size: var(--text-sm);
		text-align: left;
		cursor: pointer;
	}
	li button:hover {
		border-color: var(--border-strong);
	}
	.name {
		font-weight: 600;
	}
	.detail {
		font-size: var(--text-xs);
		color: var(--text-secondary);
	}
	.actions {
		display: flex;
		justify-content: flex-end;
		margin-top: var(--space-4);
	}
</style>
