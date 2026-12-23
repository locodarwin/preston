<script lang="ts">
	// The sidebar's series, each with how many projects it has.
	import Library from '@lucide/svelte/icons/library';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { menu, seriesActions } from '../contextMenu.svelte';
	import { canOrganize } from '../roles';
	import { session } from '../session.svelte';
	import { moveSeries } from '../sync/data';
	import { engine } from '../sync/engine.svelte';
	import { ui } from '../ui.svelte';
	import NavSection from './NavSection.svelte';

	const ws = $derived(session.library?.id ?? '');
	const replica = $derived(engine.replica(ws));
	const series = $derived(replica?.allSeries() ?? []);
	// A guest has no series.
	const organize = $derived(!session.library || canOrganize(session.library.role));
</script>

{#if organize || series.length}
	<NavSection
		id="series"
		title="Series"
		items={series}
		onadd={organize ? () => ui.newSeries() : undefined}
		addLabel="New series"
		onmove={organize ? (id, by) => moveSeries(ws, id, by) : undefined}
	>
		{#snippet row(s, keys)}
			{@const href = resolve('/(app)/series/[id]', { id: s.id })}
			<!-- eslint-disable svelte/no-navigation-without-resolve -- resolved above -->
			<a
				{href}
				{...keys}
				use:menu={seriesActions(ws, s.id)}
				aria-current={page.url.pathname === href ? 'page' : undefined}
				><Library size={16} /><span class="name">{s.name}</span><span class="count tabular"
					>{replica?.seriesProjects(s.id).length ?? 0}<span class="visually-hidden">
						projects</span
					></span
				></a
			>
			<!-- eslint-enable svelte/no-navigation-without-resolve -->
		{/snippet}
	</NavSection>
{/if}
