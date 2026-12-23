<script lang="ts">
	// A series: its name and description, its books in their order, and what
	// they share: its bible and its notes (?tab=bible, ?tab=notes).
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import Plus from '@lucide/svelte/icons/plus';
	import { MediaQuery } from 'svelte/reactivity';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { countLabel, inSeriesOrder } from '#lib/book/shelf.js';
	import { wordsLabel, wordsOf } from '#lib/book/words.js';
	import SeriesCards from '#lib/components/bible/SeriesCards.svelte';
	import SpaceTabs from '#lib/components/bible/SpaceTabs.svelte';
	import Button from '#lib/components/Button.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import BookCard from '#lib/components/library/BookCard.svelte';
	import MoreButton from '#lib/components/MoreButton.svelte';
	import { menu, seriesActions } from '#lib/contextMenu.svelte.js';
	import { pagePart } from '#lib/pagePart.js';
	import { canOrganize } from '#lib/roles.js';
	import { session } from '#lib/session.svelte.js';
	import { setSeriesDeleted } from '#lib/sync/data.js';
	import { engine } from '#lib/sync/engine.svelte.js';
	import { ui } from '#lib/ui.svelte.js';

	const ws = $derived(session.library?.id ?? '');
	const replica = $derived(engine.replica(ws));
	const series = $derived(replica?.anySeries(page.params.id ?? ''));
	const books = $derived(series ? inSeriesOrder(replica?.seriesProjects(series.id) ?? []) : []);
	const wordsIn = (projectId: string) => wordsOf(replica?.sections(projectId) ?? []);
	const total = $derived(books.reduce((sum, p) => sum + wordsIn(p.id), 0));
	const phone = new MediaQuery('max-width: 720px');
	const tab = $derived.by(() => {
		const asked = page.url.searchParams.get('tab');
		return asked === 'bible' || asked === 'notes' ? asked : null;
	});
	/** Goes elsewhere in the series, by its address. */
	function go(to: Record<string, string | null>, replace = false) {
		const u = new URL(page.url.href);
		for (const [key, value] of Object.entries(to))
			if (value) u.searchParams.set(key, value);
			else u.searchParams.delete(key);
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same page, new query
		return goto(u, { reset: false, replace });
	}
	const organize = $derived(!session.library || canOrganize(session.library.role));
</script>

<svelte:head><title>{series?.name ?? 'Series'} · Preston</title></svelte:head>

{#snippet tabs()}
	<SpaceTabs label="Parts of this series" first="Books" current={tab} />
{/snippet}

{#if series && !series.deletedAt && tab}
	<div class="whole" data-screen>
		<header class="page" use:menu={seriesActions(ws, series.id)}>
			<a class="back" href={resolve('/(app)')} aria-label="Library" title="Library"
				><ArrowLeft size={18} /></a
			>
			<h1 class="named">{series.name}</h1>
			{#if !phone.current}{@render tabs()}{/if}
			<div class="tools">
				<MoreButton
					class="more"
					label="More for this series"
					menu={seriesActions(ws, series.id)}
					omit={['open', 'new']}
				/>
			</div>
		</header>
		{#if phone.current}{@render tabs()}{/if}
		<div class="body">
			{#await pagePart(() => import('#lib/components/bible/SpacePages.svelte')) then { default: SpacePages }}
				{#key `${series.id} ${tab}`}
					<SpacePages
						{ws}
						owner={{ kind: 'series', id: series.id }}
						kind={tab}
						pageId={page.url.searchParams.get('page')}
						template={page.url.searchParams.get('template')}
						{go}
					/>
				{/key}
			{/await}
		</div>
	</div>
{:else if series && !series.deletedAt}
	<header class="page" class:wide={!phone.current}>
		<a class="back" href={resolve('/(app)')} aria-label="Library" title="Library"
			><ArrowLeft size={18} /></a
		>
		<span class="crumb">Library</span>
		{#if !phone.current}{@render tabs()}{/if}
		<div class="tools">
			<MoreButton
				class="more"
				label="More for this series"
				menu={seriesActions(ws, series.id)}
				omit={['open', 'new']}
			/>
			{#if organize}
				<Button variant="primary" onclick={() => ui.newProject(series.id)}
					><Plus size={16} />New book</Button
				>
			{/if}
		</div>
	</header>
	{#if phone.current}{@render tabs()}{/if}
	<div class="series">
		<div class="intro" use:menu={seriesActions(ws, series.id)}>
			<h1>{series.name}</h1>
			<p class="about">Series, {countLabel(books)}{books.length ? `, ${wordsLabel(total)}` : ''}</p>
			{#if series.description}<p class="description">{series.description}</p>{/if}
		</div>
		{#if books.length}
			<div class="covers">
				{#each books as p (p.id)}
					<BookCard {ws} project={p} words={wordsIn(p.id)} inSeries />
				{/each}
			</div>
		{:else}
			<p class="about">
				No books in it yet.{organize
					? " Add a new one, or choose this series in a project's details."
					: ''}
			</p>
		{/if}
		<SeriesCards {ws} seriesId={series.id} />
	</div>
{:else if series}
	<EmptyState
		page
		title="This series is in the trash"
		hint="Its projects are still in the library."
	/>
	{#if organize}
		<p class="restore">
			<Button onclick={() => void setSeriesDeleted(ws, series.id, false)}>Restore</Button>
		</p>
	{/if}
{:else if engine.hasCopy(ws)}
	<EmptyState page title="Series not found" hint="It may have been deleted." />
{/if}

<style>
	.back {
		display: grid;
		flex: none;
		place-items: center;
		width: max(var(--tap-min), 32px);
		height: max(var(--tap-min), 32px);
		margin-left: calc(-1 * var(--space-2));
		border-radius: var(--radius-md);
		color: var(--text-secondary);
	}
	.back:hover {
		background: var(--button-ghost-hover);
	}
	.crumb {
		color: var(--text-secondary);
	}
	/* One screen tall, less what the layout puts over it. */
	.whole {
		display: flex;
		flex-direction: column;
		height: calc(100% - var(--above, 0px));
		min-height: 0;
	}
	.whole > .page {
		flex: none;
		padding: 0 var(--space-3);
	}
	.body {
		display: flex;
		flex: 1;
		min-height: 0;
	}
	.body > :global(*) {
		min-width: 0;
	}
	.page > :global(.tabs) {
		margin: 0 auto;
	}
	.page {
		container-type: inline-size;
	}
	@container (max-width: 620px) {
		.wide .crumb {
			display: none;
		}
	}
	.named {
		min-width: min(120px, 100%);
		overflow: hidden;
		font-size: var(--text-lg);
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.tools {
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}
	.tools :global(.more) {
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
	.tools :global(.more:hover) {
		background: var(--button-ghost-hover);
	}
	.series {
		display: grid;
		gap: var(--space-5);
		max-width: 1240px;
		padding: var(--space-5) var(--space-6) var(--space-7);
	}
	.intro {
		display: grid;
		gap: var(--space-2);
		border-radius: var(--radius-md);
	}
	h1 {
		overflow-wrap: anywhere;
		font-size: var(--text-2xl);
	}
	.about {
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	.description {
		max-width: 70ch;
		color: var(--text-secondary);
		overflow-wrap: anywhere;
		white-space: pre-line;
	}
	.covers {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
		gap: var(--space-5);
	}
	.restore {
		display: flex;
		justify-content: center;
		margin-top: -18vh;
	}
	@media (max-width: 720px) {
		.tools {
			margin-left: auto;
		}
		.series {
			padding: var(--space-4);
		}
		.covers {
			grid-template-columns: repeat(auto-fill, minmax(130px, 1fr));
			gap: var(--space-4);
		}
	}
</style>
