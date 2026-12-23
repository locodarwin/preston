<script lang="ts">
	// A book's cover until it has a picture: its title and author on the
	// project's color. The colors are a printed book's, the same in every
	// theme. Decoration: the title is beside it as text.
	import { coverColor } from '../../book/shelf';
	import type { Project } from '../../sync/entities';

	interface Props {
		project: Pick<Project, 'name' | 'authorName' | 'color' | 'seriesNumber'>;
		/** Says "Book 2" at the foot in place of the author. */
		numbered?: boolean;
		/** For a row's thumbnail: the color and the spine alone. */
		small?: boolean;
	}

	let { project, numbered = false, small = false }: Props = $props();
	const foot = $derived(
		numbered && project.seriesNumber ? `Book ${project.seriesNumber}` : project.authorName
	);
	// A long title takes a smaller size, so it fits.
	const size = $derived(
		project.name.length > 60 ? 'long' : project.name.length > 28 ? 'medium' : 'short'
	);
</script>

<span
	class="cover {size}"
	class:small
	style:background={`var(--cover-${coverColor(project.color)})`}
	aria-hidden="true"
>
	{#if !small}
		<span class="title">{project.name}</span>
		<span class="rule"></span>
		<span class="foot">{foot}</span>
	{/if}
</span>

<style>
	.cover {
		container-type: inline-size;
		position: relative;
		display: flex;
		flex-direction: column;
		align-items: center;
		width: 100%;
		aspect-ratio: 2 / 3;
		padding: 12% 10% 9% 13%;
		overflow: hidden;
		border-radius: var(--radius-sm);
		box-shadow: var(--shadow-md);
		color: var(--cover-text);
		text-align: center;
	}
	/* The spine's fold. */
	.cover::before {
		content: '';
		position: absolute;
		inset: 0 auto 0 0;
		width: 4%;
		background: var(--cover-fold);
	}
	.title {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 6;
		line-clamp: 6;
		overflow: hidden;
		overflow-wrap: anywhere;
		font-family: var(--font-manuscript);
		font-size: 12cqw;
		font-weight: 600;
		line-height: 1.2;
	}
	.medium .title {
		font-size: 10cqw;
	}
	.long .title {
		font-size: 8cqw;
	}
	.rule {
		flex: none;
		width: 18%;
		height: 2px;
		margin-top: 9cqw;
		background: currentColor;
		opacity: 0.55;
	}
	.foot {
		margin-top: auto;
		max-width: 100%;
		overflow: hidden;
		font-size: 6.5cqw;
		font-weight: 500;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.small {
		width: 22px;
		padding: 0;
		border-radius: 2px;
		box-shadow: var(--shadow-sm);
	}
</style>
