<script lang="ts">
	// The library: where writing left off, then every series with its books,
	// the books in none, and the scripts and essays; or all of them as a list.
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import LayoutGrid from '@lucide/svelte/icons/layout-grid';
	import List from '@lucide/svelte/icons/list';
	import Plus from '@lucide/svelte/icons/plus';
	import { resolve } from '$app/paths';
	import { sectionName } from '#lib/book/names.js';
	import { countLabel, shelve } from '#lib/book/shelf.js';
	import { numbersOf } from '#lib/book/numbers.js';
	import { wordsLabel, wordsOf } from '#lib/book/words.js';
	import Button from '#lib/components/Button.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import BookCard from '#lib/components/library/BookCard.svelte';
	import ProjectTable from '#lib/components/library/ProjectTable.svelte';
	import ResumeCard from '#lib/components/library/ResumeCard.svelte';
	import { menu, seriesActions } from '#lib/contextMenu.svelte.js';
	import { lastOpen } from '#lib/lastOpen.js';
	import { layout } from '#lib/layout.svelte.js';
	import { canOrganize } from '#lib/roles.js';
	import { session } from '#lib/session.svelte.js';
	import type { Project } from '#lib/sync/entities.js';
	import { engine } from '#lib/sync/engine.svelte.js';
	import { ui } from '#lib/ui.svelte.js';

	const ws = $derived(session.library?.id ?? '');
	const replica = $derived(engine.replica(ws));
	const projects = $derived(replica?.projects() ?? []);
	const shelf = $derived(shelve(projects, replica?.allSeries() ?? []));
	const organize = $derived(!session.library || canOrganize(session.library.role));

	const wordsIn = (projectId: string) => wordsOf(replica?.sections(projectId) ?? []);
	const editedAt = (projectId: string) => replica?.projectEdited(projectId) ?? '';
	const total = (list: Project[]) => list.reduce((sum, p) => sum + wordsIn(p.id), 0);

	/** Where writing left off here, while it is still in the library. */
	const resume = $derived.by(() => {
		const at = lastOpen(ws);
		const project = projects.find((p) => p.id === at?.projectId);
		const section = at && replica?.section(at.sectionId);
		if (!project || !section || section.deletedAt || section.projectId !== project.id) return null;
		const parent = section.parentId ? replica?.section(section.parentId) : undefined;
		const numbers = numbersOf(replica?.sections(project.id) ?? []);
		return {
			project,
			section,
			chapter:
				parent?.kind === 'chapter'
					? sectionName(parent, numbers.get(parent.id), project.language)
					: ''
		};
	});
</script>

<svelte:head><title>Library · Preston</title></svelte:head>

<header class="page">
	<h1>Library</h1>
	<div class="tools">
		{#if projects.length}
			<div class="views" role="group" aria-label="Show as">
				<button
					type="button"
					aria-label="Covers"
					title="Covers"
					aria-pressed={layout.libraryView === 'covers'}
					onclick={() => layout.setLibraryView('covers')}><LayoutGrid size={18} /></button
				>
				<button
					type="button"
					aria-label="List"
					title="List"
					aria-pressed={layout.libraryView === 'list'}
					onclick={() => layout.setLibraryView('list')}><List size={18} /></button
				>
			</div>
		{/if}
		{#if organize && projects.length}
			<Button onclick={() => ui.importBook()}>Import…</Button>
			<Button variant="primary" onclick={() => ui.newProject()}
				><Plus size={16} /><span>New<span class="rest">&nbsp;writing&nbsp;project</span></span
				></Button
			>
		{/if}
	</div>
</header>

{#if !projects.length && !shelf.series.length}
	<EmptyState
		title={organize ? 'Start your first writing project' : 'No writing projects yet'}
		hint={organize
			? 'A project is one book, story, essay or script.'
			: 'Projects shared with you show here.'}
	/>
	{#if organize}
		<p class="start">
			<Button onclick={() => ui.importBook()}>Import…</Button>
			<Button variant="primary" onclick={() => ui.newProject()}
				><Plus size={16} />New writing project</Button
			>
		</p>
	{/if}
{:else}
	<div class="library">
		{#if resume}
			<ResumeCard {...resume} editedAt={editedAt(resume.project.id)} />
		{/if}
		{#if layout.libraryView === 'list'}
			<ProjectTable
				{ws}
				{projects}
				label="Writing projects"
				{wordsIn}
				{editedAt}
				seriesOf={(p) => {
					const s = replica?.series(p.seriesId);
					if (!s || s.deletedAt) return '';
					return p.seriesNumber ? `${s.name}, ${p.seriesNumber}` : s.name;
				}}
			/>
		{:else}
			{#each shelf.series as { series, projects: books } (series.id)}
				{@const href = resolve('/(app)/series/[id]', { id: series.id })}
				<section aria-labelledby="series-{series.id}">
					<div class="head" use:menu={seriesActions(ws, series.id)}>
						<h2 id="series-{series.id}">{series.name}</h2>
						<span class="about"
							>Series · {countLabel(books)}{books.length
								? ` · ${wordsLabel(total(books))}`
								: ''}</span
						>
						<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved above -->
						<a class="open" {href} aria-label="Open {series.name}">Open<ChevronRight size={16} /></a
						>
					</div>
					{#if books.length}
						<div class="covers">
							{#each books as p (p.id)}
								<BookCard {ws} project={p} words={wordsIn(p.id)} inSeries />
							{/each}
						</div>
					{:else}
						<p class="about">No books in it yet.</p>
					{/if}
				</section>
			{/each}
			{#if shelf.standalone.length}
				<section aria-labelledby="standalone">
					<div class="head">
						<h2 id="standalone">{shelf.series.length ? 'Standalone' : 'Books'}</h2>
					</div>
					<div class="covers">
						{#each shelf.standalone as p (p.id)}
							<BookCard {ws} project={p} words={wordsIn(p.id)} />
						{/each}
					</div>
				</section>
			{/if}
			{#if shelf.scripts.length}
				<section aria-labelledby="scripts">
					<div class="head"><h2 id="scripts">Scripts and essays</h2></div>
					<ProjectTable
						{ws}
						projects={shelf.scripts}
						label="Scripts and essays"
						{wordsIn}
						{editedAt}
					/>
				</section>
			{/if}
		{/if}
	</div>
{/if}

<style>
	.tools {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		margin-left: auto;
	}
	.views {
		display: flex;
		gap: 2px;
	}
	.views button {
		display: grid;
		place-items: center;
		width: max(var(--tap-min), 32px);
		height: max(var(--tap-min), 32px);
		padding: 0;
		border: none;
		border-radius: var(--radius-md);
		background: none;
		color: var(--text-secondary);
		cursor: pointer;
	}
	.views button:hover {
		background: var(--button-ghost-hover);
	}
	.views button[aria-pressed='true'] {
		background: var(--accent-soft);
		color: var(--accent-text);
	}
	.start {
		display: flex;
		gap: var(--space-2);
		justify-content: center;
		margin-top: -18vh;
	}
	.library {
		display: grid;
		gap: var(--space-6);
		max-width: 1240px;
		padding: var(--space-5) var(--space-6) var(--space-7);
	}
	section {
		min-width: 0;
	}
	.head {
		display: flex;
		align-items: baseline;
		gap: var(--space-2);
		margin-bottom: var(--space-3);
		border-radius: var(--radius-md);
	}
	h2 {
		overflow-wrap: anywhere;
		font-size: var(--text-lg);
	}
	.about {
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	.open {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		margin-left: auto;
		border-radius: var(--radius-sm);
		color: var(--text-secondary);
		font-size: var(--text-sm);
		font-weight: 550;
	}
	.open:hover {
		color: var(--accent-text);
	}
	.covers {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
		gap: var(--space-5);
	}
	@media (max-width: 720px) {
		/* Room for the title beside the buttons. */
		.tools {
			gap: var(--space-2);
		}
		.rest {
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			clip-path: inset(50%);
			white-space: pre;
		}
		.library {
			gap: var(--space-5);
			padding: var(--space-4);
		}
		.head {
			flex-wrap: wrap;
		}
		.covers {
			grid-template-columns: repeat(auto-fill, minmax(130px, 1fr));
			gap: var(--space-4);
		}
	}
</style>
