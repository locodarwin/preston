<script lang="ts">
	// A project's status, in the color its stage has.
	import { STATUS_NAMES } from '../../book/names';
	import { STATUS_COLORS } from '../../book/shelf';
	import type { ProjectStatus } from '../../sync/entities';

	let { status }: { status: ProjectStatus } = $props();
	const color = $derived(STATUS_COLORS[status]);
</script>

<span
	class="status"
	class:plain={!color}
	style:--chip={color ? `var(--palette-${color})` : undefined}
	style:--chip-soft={color ? `var(--palette-${color}-soft)` : undefined}
	>{STATUS_NAMES[status]}</span
>

<style>
	.status {
		display: inline-flex;
		align-items: center;
		width: fit-content;
		min-height: calc(22px * var(--ui-scale));
		padding: 0 var(--space-2);
		border-radius: var(--radius-full);
		background: var(--chip-soft);
		/* The hue, taken most of the way to the text color, so it reads on its tint. */
		color: color-mix(in oklab, var(--chip) 45%, var(--text-primary));
		font-size: var(--text-xs);
		font-weight: 550;
		white-space: nowrap;
	}
	.plain {
		background: var(--surface-2);
		color: var(--text-secondary);
	}
</style>
