<script lang="ts">
	// A place to choose files or a folder, or drop them. Reading a folder that
	// was dropped takes a moment, so what was picked arrives when it is ready.
	import Upload from '@lucide/svelte/icons/upload';
	import { pickedFolder, readDropped, type Picked } from '../../files';
	import type { PickedFile } from '../../import/run';
	import Button from '../Button.svelte';

	interface Props {
		/** What it takes, in words. */
		hint: string;
		accept: string;
		onpick: (files: PickedFile[]) => void;
	}
	let { hint, accept, onpick }: Props = $props();
	let over = $state(false);
	let files = $state<HTMLInputElement>();
	let folder = $state<HTMLInputElement>();
	/** iPhones and iPads have no folders to choose. */
	const folders =
		'webkitdirectory' in document.createElement('input') &&
		!/iP(?:hone|ad|od)/.test(navigator.userAgent);

	const send = (picked: Picked[]) => {
		if (picked.length)
			onpick(
				picked.map(({ file, dirs }) => ({ path: [...dirs, file.name].join('/'), bytes: file }))
			);
	};
	function drop(e: DragEvent) {
		e.preventDefault();
		over = false;
		// Taken now: the drop holds nothing once this is over.
		const plain = Array.from(e.dataTransfer?.files ?? [], (file) => ({ file, dirs: [] }));
		void readDropped(e.dataTransfer?.items ?? null).then((p) => send(p.length ? p : plain));
	}
	function chosen(input: HTMLInputElement, whole: boolean) {
		const list = Array.from(input.files ?? []);
		// The same file can be chosen again after it was changed.
		input.value = '';
		send(whole ? pickedFolder(list) : list.map((file) => ({ file, dirs: [] })));
	}
</script>

<div
	class="drop"
	class:over
	role="group"
	aria-label="Files to import"
	ondragover={(e) => {
		e.preventDefault();
		over = true;
	}}
	ondragleave={() => (over = false)}
	ondrop={drop}
>
	<Upload size={28} />
	<p>{hint}</p>
	<div class="buttons">
		<Button variant="primary" onclick={() => files?.click()}>Choose files</Button>
		{#if folders}<Button onclick={() => folder?.click()}>Choose a folder</Button>{/if}
	</div>
	<input
		bind:this={files}
		type="file"
		multiple
		{accept}
		hidden
		onchange={(e) => chosen(e.currentTarget, false)}
	/>
	<input
		bind:this={folder}
		type="file"
		webkitdirectory
		hidden
		onchange={(e) => chosen(e.currentTarget, true)}
	/>
</div>

<style>
	.drop {
		display: grid;
		justify-items: center;
		gap: var(--space-3);
		padding: var(--space-6) var(--space-4);
		border: 2px dashed var(--border-strong);
		border-radius: var(--radius-lg);
		color: var(--text-secondary);
		text-align: center;
	}
	.over {
		border-color: var(--accent);
		background: var(--accent-soft);
	}
	.buttons {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: var(--space-2);
	}
</style>
