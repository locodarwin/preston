<script lang="ts">
	// The sidebar's projects, in the library's order.
	import Notebook from '@lucide/svelte/icons/notebook';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { menu, projectActions } from '../contextMenu.svelte';
	import { projectColor } from '../projectColor';
	import { canOrganize } from '../roles';
	import { session } from '../session.svelte';
	import { moveProject } from '../sync/data';
	import { engine } from '../sync/engine.svelte';
	import { ui } from '../ui.svelte';
	import NavSection from './NavSection.svelte';

	const ws = $derived(session.library?.id ?? '');
	const projects = $derived(engine.replica(ws)?.projects() ?? []);
	const organize = $derived(!session.library || canOrganize(session.library.role));
</script>

<NavSection
	id="projects"
	title="Subnotebooks"
	items={projects}
	onadd={organize ? () => ui.newProject() : undefined}
	addLabel="New subnotebook"
	onmove={organize ? (id, by) => moveProject(ws, id, by) : undefined}
>
	{#snippet row(p, keys)}
		{@const href = resolve('/(app)/projects/[id]', { id: p.id })}
		<!-- eslint-disable svelte/no-navigation-without-resolve -- resolved above -->
		<a
			{href}
			{...keys}
			use:menu={projectActions(ws, p.id)}
			aria-current={page.url.pathname === href ? 'page' : undefined}
			><Notebook size={16} color={`var(--palette-${projectColor(p.color)})`} /><span class="name"
				>{p.name}</span
			></a
		>
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
	{/snippet}
</NavSection>
