<script lang="ts">
	// The style guide's right-click menu (contextMenu.svelte.ts): a page's, as it opens
	// at the pointer, drawn in place here. The app opens it from a right-click, Shift
	// F10 or the Menu key, or as a sheet from a held finger.
	import ContextMenu from '#lib/components/ContextMenu.svelte';
	import type { MenuSpec } from '#lib/contextMenu.svelte.js';

	const spec: MenuSpec = {
		name: 'Frost dates',
		kind: 'note actions',
		items: [
			{ id: 'open', label: 'Open', command: 'page.open' },
			{ id: 'rename', label: 'Rename', command: 'page.rename' },
			{ id: 'copy', label: 'Copy', sub: () => [] },
			'separator',
			{ id: 'up', label: 'Move up', command: 'page.move-up' },
			{ id: 'down', label: 'Move down', command: 'page.move-down' },
			'separator',
			{ id: 'delete', label: 'Delete', command: 'page.delete', danger: true }
		]
	};
	const colors: MenuSpec = {
		name: 'Garden',
		kind: 'choices',
		items: [
			{ id: 'green', label: 'Green', checked: false },
			{ id: 'teal', label: 'Teal', checked: true },
			{ id: 'orange', label: 'Orange', checked: false }
		]
	};
	const anchor = document.createElement('div');
</script>

<section>
	<h2>Right-click menus</h2>
	<p class="note">
		A note's menu, and a list with a check. The row it acts on is lit while it is open.
	</p>
	<div class="row">
		<ContextMenu inline open={{ spec, x: 0, y: 0, sheet: false, anchor, back: null }} />
		<ContextMenu inline open={{ spec: colors, x: 0, y: 0, sheet: false, anchor, back: null }} />
		<p class="menu-lit lit">Frost dates</p>
	</div>
</section>

<style>
	.row {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-start;
		gap: var(--space-4);
	}
	.lit {
		margin: 0;
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md);
	}
</style>
