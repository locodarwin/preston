<script lang="ts">
	// A project on the library's shelf: its cover, name, length and status,
	// all one link, with the project's right-click menu.
	import { resolve } from '$app/paths';
	import { TYPE_NAMES } from '../../book/names';
	import { wordsLabel } from '../../book/words';
	import { menu, projectActions } from '../../contextMenu.svelte';
	import type { Project } from '../../sync/entities';
	import Cover from './Cover.svelte';
	import StatusChip from './StatusChip.svelte';

	interface Props {
		ws: string;
		project: Project;
		words: number;
		/** In its series: its number shows on the cover, and its type is left out. */
		inSeries?: boolean;
	}

	let { ws, project, words, inSeries = false }: Props = $props();
</script>

<a
	class="book"
	href={resolve('/(app)/projects/[id]', { id: project.id })}
	use:menu={projectActions(ws, project.id)}
	data-project={project.id}
>
	<Cover {project} numbered={inSeries} />
	<span class="name"
		>{#if inSeries && project.seriesNumber}<span class="visually-hidden"
				>Book {project.seriesNumber}:
			</span>{/if}{project.name}</span
	>
	<span class="about"
		>{#if !(inSeries && project.type === 'novel')}{`${TYPE_NAMES[project.type]} · `}{/if}{wordsLabel(
			words
		)}</span
	>
	<StatusChip status={project.status} />
</a>

<style>
	.book {
		display: grid;
		align-content: start;
		gap: var(--space-1);
		min-width: 0;
		border-radius: var(--radius-md);
		transition: transform var(--dur-micro) var(--ease);
	}
	.book:hover {
		transform: translateY(calc(-2px * var(--motion)));
	}
	.book:hover .name {
		color: var(--accent-text);
	}
	.name {
		margin-top: var(--space-2);
		overflow-wrap: anywhere;
		font-weight: 600;
		line-height: 1.3;
	}
	.about {
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	.book > :global(.status) {
		margin-top: var(--space-1);
	}
</style>
