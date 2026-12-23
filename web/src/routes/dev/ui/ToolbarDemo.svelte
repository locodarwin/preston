<script lang="ts">
	// The style guide's formatting toolbar: the real one on a sample note, as wide
	// as it gets and folded to fit a narrow bar.
	import DocEditor from '#lib/components/doc/DocEditor.svelte';
	import type { ToolbarParts } from '#lib/docs/toolbar.js';
	import { SAMPLE_WS } from './sample';

	let editor = $state<{ toolbar(): ToolbarParts | null }>();
	const parts = $derived(editor?.toolbar() ?? null);
</script>

<section>
	<h2>Formatting toolbar</h2>
	<p class="note">
		The toolbar in a note's bar. It folds its rarer buttons into Insert and More formatting when the
		bar is short of room; the second one below has 300 px.
	</p>
	{#if parts}
		<div class="bar">
			<parts.Toolbar {...parts} room={2000} />
		</div>
		<div class="bar narrow">
			<parts.Toolbar {...parts} room={300} />
		</div>
	{/if}
	<DocEditor
		ws={SAMPLE_WS}
		noteId="sample-toolbar"
		markdown=""
		label="Toolbar note"
		placeholder="Type here, then try the toolbar."
		note
		bind:this={editor}
	/>
</section>

<style>
	.bar {
		display: flex;
		align-items: center;
		min-height: calc(46px * var(--control-scale));
		margin-bottom: var(--space-2);
		padding: calc(var(--space-1) - 1px) calc(var(--space-3) - 1px);
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-md);
		background: var(--surface-0);
	}
	.narrow {
		width: 340px;
	}
</style>
