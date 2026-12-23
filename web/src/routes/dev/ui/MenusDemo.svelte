<script lang="ts">
	// The style guide's right-click menu (contextMenu.svelte.ts): a chapter's, as it opens
	// at the pointer, drawn in place here. The app opens it from a right-click, Shift
	// F10 or the Menu key, or as a sheet from a held finger.
	import ContextMenu from '#lib/components/ContextMenu.svelte';
	import type { MenuSpec } from '#lib/contextMenu.svelte.js';

	const spec: MenuSpec = {
		name: 'The gate',
		kind: 'chapter actions',
		items: [
			{ id: 'open', label: 'Open', command: 'section.open' },
			{ id: 'rename', label: 'Rename', command: 'section.rename' },
			{ id: 'add', label: 'Add', sub: () => [] },
			'separator',
			{ id: 'up', label: 'Move up', command: 'section.move-up' },
			{ id: 'down', label: 'Move down', command: 'section.move-down' },
			'separator',
			{ id: 'delete', label: 'Delete', command: 'section.delete', danger: true }
		]
	};
	const statuses: MenuSpec = {
		name: 'The Walled Garden',
		kind: 'choices',
		items: [
			{ id: 'planning', label: 'Planning', checked: false },
			{ id: 'drafting', label: 'Drafting', checked: true },
			{ id: 'revising', label: 'Revising', checked: false }
		]
	};
	const anchor = document.createElement('div');
</script>

<section>
	<h2>Right-click menus</h2>
	<p class="note">
		A chapter's menu, and a list with a check. The row it acts on is lit while it is open.
	</p>
	<div class="row">
		<ContextMenu inline open={{ spec, x: 0, y: 0, sheet: false, anchor, back: null }} />
		<ContextMenu inline open={{ spec: statuses, x: 0, y: 0, sheet: false, anchor, back: null }} />
		<p class="menu-lit lit">The gate</p>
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
