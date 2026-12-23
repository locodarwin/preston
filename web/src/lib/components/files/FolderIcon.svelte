<script lang="ts">
	// A folder in Files, or a subnotebook's, which has a notebook for one. As a tile, a square
	// the height of a phone's list row leads with.
	import Folder from '@lucide/svelte/icons/folder';
	import Notebook from '@lucide/svelte/icons/notebook';

	let { subnotebook = false, tile = false }: { subnotebook?: boolean; tile?: boolean } = $props();
</script>

<span class="folder" class:subnotebook class:tile aria-hidden="true">
	{#if subnotebook}<Notebook size={tile ? 22 : 18} />{:else}<Folder size={tile ? 22 : 18} />{/if}
</span>

<style>
	.folder {
		display: inline-flex;
		flex: none;
		justify-content: center;
		min-width: calc(38px * var(--ui-scale));
		color: var(--palette-teal);
	}
	.subnotebook {
		color: var(--palette-amber);
	}
	.tile {
		align-items: center;
		width: 40px;
		height: 40px;
		min-width: 0;
		border-radius: var(--radius-md);
		background: var(--palette-teal-soft);
	}
	.tile.subnotebook {
		background: var(--palette-amber-soft);
	}
</style>
