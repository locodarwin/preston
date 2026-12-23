<script lang="ts">
	// What the books of a series share, on the series' own page: its bible,
	// and its notes, with what was changed last in each.
	import { ownerName, pageTitle, spaceHref } from '../../pages';
	import { canOrganize } from '../../roles';
	import { session } from '../../session.svelte';
	import { engine } from '../../sync/engine.svelte';
	import type { SpaceKind } from '../../sync/entities';
	import { placeOf, usersOf, type Owner } from '../../sync/spaces';
	import { relative } from '../../time';
	import Button from '../Button.svelte';

	interface Props {
		ws: string;
		seriesId: string;
	}
	let { ws, seriesId }: Props = $props();
	const replica = $derived(engine.replica(ws));
	const organize = $derived(!session.library || canOrganize(session.library.role));
	const owner = $derived<Owner>({ kind: 'series', id: seriesId });
	const cards = $derived(
		(['bible', 'notes'] as SpaceKind[]).map((kind) => {
			const place = placeOf(owner, kind);
			const pages = replica?.pages(place.id) ?? [];
			const recent = pages
				.map((page) => ({ page, at: replica?.pageEdited(page.id) ?? '' }))
				.sort((a, b) => (a.at < b.at ? 1 : -1))
				.slice(0, 3);
			return { kind, place, count: pages.length, recent };
		})
	);
	/** Books and series outside this one that use its bible too. */
	const others = $derived(
		(replica ? usersOf(replica, placeOf(owner, 'bible').id) : [])
			.filter(({ owner: o }) =>
				o.kind === 'project' ? replica?.project(o.id) : replica?.series(o.id)
			)
			.map(({ owner: o }) => ownerName(replica!, o))
	);
	let sharing = $state(false);
</script>

<div class="cards">
	{#each cards as c (c.kind)}
		<section aria-labelledby="card-{c.kind}">
			<h2 id="card-{c.kind}">{c.kind === 'bible' ? 'Series compendium' : 'Series notes'}</h2>
			<p>
				{c.count === 1 ? '1 page' : `${c.count} pages`}.
				{c.kind === 'bible'
					? 'Shared by every book of the series. Each book also has a compendium of its own.'
					: 'For the whole series. Each book also has notes of its own.'}
			</p>
			{#if c.kind === 'bible' && others.length}<p>Also used by {others.join(', ')}.</p>{/if}
			{#if c.recent.length}
				<ul>
					{#each c.recent as { page, at } (page.id)}
						<li>
							<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- spaceHref resolves it -->
							<a href={spaceHref(owner, c.kind, page.id)}>{pageTitle(page)}</a>
							{#if at}<span>{relative(at)}</span>{/if}
						</li>
					{/each}
				</ul>
			{/if}
			<div class="do">
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- spaceHref resolves it -->
				<a class="open" href={spaceHref(owner, c.kind)}
					>{c.kind === 'bible' ? 'Open the compendium' : 'Open the notes'}</a
				>
				{#if c.kind === 'bible' && organize}
					<Button size="sm" variant="ghost" onclick={() => (sharing = true)}
						>Use in another book…</Button
					>
				{/if}
			</div>
		</section>
	{/each}
</div>
{#if sharing}
	{#await import('./SharedWith.svelte') then { default: SharedWith }}
		<SharedWith {ws} place={placeOf(owner, 'bible')} onclose={() => (sharing = false)} />
	{/await}
{/if}

<style>
	.cards {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr));
		gap: var(--space-4);
	}
	section {
		display: grid;
		align-content: start;
		gap: var(--space-2);
		padding: var(--space-4);
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-lg);
	}
	h2 {
		font-size: var(--text-lg);
	}
	p {
		margin: 0;
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: var(--space-3);
		min-height: max(var(--tap-min), 28px);
		font-size: var(--text-sm);
	}
	li a {
		min-width: 0;
		overflow: hidden;
		color: var(--text-primary);
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	li span {
		flex: none;
		color: var(--text-secondary);
		font-size: var(--text-xs);
	}
	.do {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
	}
	.open {
		display: inline-flex;
		align-items: center;
		min-height: max(var(--tap-min), 28px);
		color: var(--accent-text);
		font-size: var(--text-sm);
		font-weight: 550;
	}
</style>
