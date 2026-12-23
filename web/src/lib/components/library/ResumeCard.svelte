<script lang="ts">
	// Where writing left off on this device: the project, the section, and the
	// last words of it, with a way straight back.
	import Feather from '@lucide/svelte/icons/feather';
	import { sectionName } from '../../book/names';
	import { lastWords } from '../../book/words';
	import { sectionHref } from '../../links';
	import type { Project, Section } from '../../sync/entities';
	import { relative } from '../../time';

	interface Props {
		project: Project;
		section: Section;
		/** The chapter it is in, already named with its number. */
		chapter?: string;
		editedAt: string;
	}

	let { project, section, chapter = '', editedAt }: Props = $props();
	const tail = $derived(lastWords(section.body, 14));
</script>

<section class="resume" aria-label="Resume writing">
	<span class="mark" aria-hidden="true"><Feather size={20} /></span>
	<div class="where">
		<p>
			<strong>{project.name}</strong>
			{[chapter, sectionName(section)].filter(Boolean).join(', ')}
		</p>
		{#if tail}<p class="tail">{tail}</p>{/if}
	</div>
	<span class="edited">Edited {relative(editedAt)}</span>
	<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- sectionHref's address -->
	<a class="go" href={sectionHref(section)}>Resume writing</a>
</section>

<style>
	.resume {
		display: flex;
		align-items: center;
		gap: var(--space-4);
		padding: calc(var(--space-4) - 1px);
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-lg);
		background: var(--surface-1);
	}
	.mark {
		display: grid;
		flex: none;
		place-items: center;
		width: 38px;
		height: 38px;
		border-radius: var(--radius-md);
		background: var(--accent-soft);
		color: var(--accent-text);
	}
	.where {
		flex: 1;
		min-width: 0;
	}
	.where p {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.tail {
		color: var(--text-secondary);
		font-family: var(--font-manuscript);
	}
	.edited {
		flex: none;
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	.go {
		display: inline-flex;
		flex: none;
		align-items: center;
		min-height: max(var(--tap-min), calc(34px * var(--control-scale)));
		padding: 0 var(--space-4);
		border-radius: var(--button-radius);
		background: var(--button-primary-bg);
		color: var(--button-primary-text);
		font-size: var(--text-sm);
		font-weight: 550;
		white-space: nowrap;
	}
	.go:hover {
		background: var(--button-primary-hover);
	}
	@media (max-width: 720px) {
		.resume {
			display: grid;
			grid-template-columns: auto minmax(0, 1fr);
			gap: var(--space-3);
		}
		.edited {
			grid-column: 2;
		}
		.go {
			grid-column: 1 / -1;
			justify-content: center;
		}
	}
</style>
